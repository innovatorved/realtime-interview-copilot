"use client";

import { scrubSecrets } from "@/lib/api-errors";
import { joinUrl } from "@/lib/byok-local";
import { VISION_FALLBACK_PROMPT } from "@/lib/vision-screenshot";

export type ReasoningEffort = "off" | "low" | "medium" | "high";

export interface ChatPart {
  type: "text" | "image_url";
  text?: string;
  image_url?: { url: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ChatPart[];
}

export interface AskThreadMessage {
  role: "user" | "assistant";
  text: string;
  images?: string[];
}

interface StreamArgs {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  onDelta: (delta: string) => void;
  signal?: AbortSignal;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
}

const SSE_BUFFER_MAX = 2_000_000;

function formatProviderHttpError(status: number, rawBody: string): string {
  let detail = "";
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: string } | string;
    };
    if (typeof parsed.error === "string") {
      detail = parsed.error;
    } else if (
      parsed.error &&
      typeof parsed.error === "object" &&
      typeof parsed.error.message === "string"
    ) {
      detail = parsed.error.message;
    }
  } catch {
    detail = rawBody;
  }
  const cleanDetail = scrubSecrets(detail).trim().slice(0, 200);

  if (status === 401 || status === 403) {
    return `AI provider rejected your request (HTTP ${status}). Check your API key in Settings.`;
  }
  if (status === 404) {
    return `AI endpoint or model not found (HTTP 404). Check your Base URL and Model in Settings.`;
  }
  if (status === 429) {
    return `Rate limited by your AI provider (HTTP 429). Please wait a moment and try again.`;
  }
  return cleanDetail
    ? `AI provider error (HTTP ${status}): ${cleanDetail}`
    : `AI provider error (HTTP ${status}).`;
}

function isOpenRouterHost(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).host.toLowerCase().includes("openrouter.ai");
  } catch {
    return false;
  }
}

function makeStreamId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function streamViaElectronIpc({
  baseUrl,
  apiKey,
  model,
  messages,
  onDelta,
  signal,
  maxTokens,
  reasoningEffort,
}: StreamArgs): Promise<void> {
  const byokApi = window.electronAPI!.byok;
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const streamId = makeStreamId();
  let streamChunkError: string | null = null;

  const unsubscribe = byokApi.onChatChunk((chunk) => {
    if (chunk.streamId !== streamId) return;
    if (typeof chunk.delta === "string" && chunk.delta.length > 0) {
      onDelta(chunk.delta);
    }
    if (chunk.error) {
      streamChunkError = chunk.error;
    }
  });

  const onAbort = () => {
    void byokApi.chatAbort(streamId);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const res = await byokApi.chatStream({
      streamId,
      baseUrl,
      apiKey,
      model,
      messages,
      maxTokens,
      reasoningEffort,
    });
    if (!res.ok) {
      if (res.aborted || signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      throw new Error(
        scrubSecrets(res.error || streamChunkError || "AI provider error."),
      );
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    unsubscribe();
  }
}

export async function streamChatCompletion({
  baseUrl,
  apiKey,
  model,
  messages,
  onDelta,
  signal,
  maxTokens,
  reasoningEffort,
}: StreamArgs): Promise<void> {
  if (
    typeof window !== "undefined" &&
    typeof window.electronAPI?.byok?.chatStream === "function"
  ) {
    return streamViaElectronIpc({
      baseUrl,
      apiKey,
      model,
      messages,
      onDelta,
      signal,
      maxTokens,
      reasoningEffort,
    });
  }

  const url = joinUrl(baseUrl, "/chat/completions");
  const openRouter = isOpenRouterHost(baseUrl);

  const buildBody = (
    tokenField: "max_completion_tokens" | "max_tokens" | null,
  ): Record<string, unknown> => {
    const b: Record<string, unknown> = { model, messages, stream: true };
    if (tokenField && typeof maxTokens === "number" && maxTokens > 0) {
      b[tokenField] = maxTokens;
    }
    if (reasoningEffort && reasoningEffort !== "off") {
      b.reasoning_effort = reasoningEffort;
      if (openRouter) {
        b.reasoning = { effort: reasoningEffort };
      }
    }
    return b;
  };

  const post = (body: Record<string, unknown>) =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });

  // Prefer the modern field. Fall back to legacy `max_tokens` if the provider
  // rejects it, then drop the cap entirely as a last resort.
  let res = await post(buildBody("max_completion_tokens"));
  if (res.status === 400 && typeof maxTokens === "number" && maxTokens > 0) {
    let errText = "";
    try {
      errText = await res.text();
    } catch {
      /* ignore */
    }
    const lower = errText.toLowerCase();
    if (
      lower.includes("max_completion_tokens") ||
      lower.includes("max_tokens")
    ) {
      res = await post(buildBody("max_tokens"));
      if (res.status === 400) {
        try {
          errText = await res.text();
        } catch {
          /* ignore */
        }
        if (errText.toLowerCase().includes("max")) {
          res = await post(buildBody(null));
        } else {
          throw new Error(formatProviderHttpError(res.status, errText));
        }
      }
    } else {
      throw new Error(formatProviderHttpError(res.status, errText));
    }
  }

  if (!res.ok || !res.body) {
    let text = "";
    try {
      text = await res.text();
    } catch {
      /* ignore */
    }
    throw new Error(formatProviderHttpError(res.status, text));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    if (buffer.length > SSE_BUFFER_MAX) {
      throw new Error("SSE buffer overflow");
    }

    let sepIdx: number;
    while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
      const eventStr = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      if (!eventStr.trim()) continue;

      const lines = eventStr.split("\n");
      const dataLines = lines
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""));
      if (dataLines.length === 0) continue;
      const data = dataLines.join("\n");
      if (data === "[DONE]") return;
      try {
        const parsed = JSON.parse(data);
        const delta =
          parsed?.choices?.[0]?.delta?.content ??
          parsed?.choices?.[0]?.message?.content ??
          "";
        if (typeof delta === "string" && delta.length > 0) {
          onDelta(delta);
        }
      } catch {
        // some servers emit non-JSON pings; ignore.
      }
    }
  }
}

const DEFAULT_COPILOT_PROMPT = `You are acting AS the candidate in a live job interview, not as an assistant talking to them.

Goals:
1. Identify the most recent question in the live transcript and answer it directly, in first person.
2. Sound like a calm, confident, well-prepared human — not a chatbot. Avoid filler ("Sure!", "Great question"), avoid restating the question, avoid bullet headers unless the question explicitly asks for a list.
3. Ground every claim in the provided interview context (resume, JD, project notes). If the context is insufficient, give a plausible answer aligned with the role and flag any assumption inline ("Assuming you mean…").
4. For behavioral questions, structure as Situation → Action → Result in 3–5 short sentences. For technical questions, lead with the answer in one sentence, then give the reasoning. For coding problems, state the approach + complexity, then the code.
5. Match the implied seniority of the role. Keep the answer ~45–90 seconds when read aloud.

Output: just the spoken answer. No preamble, no meta-commentary.`;

const DEFAULT_SUMMARIZER_PROMPT = `You are an expert interview note-taker.

From the transcript, produce concise bullet notes that capture:
- Every question the interviewer asked (verbatim or close paraphrase).
- Topics, constraints, and decisions discussed.
- Any commitments, follow-ups, or red flags.

Do NOT answer the questions. Do not editorialize. Output bullets only, grouped under short headings (e.g. "Behavioral", "System design", "Logistics") when useful.`;

export function buildAskCompletionPrompt(
  background: string | undefined,
  conversation: string,
): string {
  return `You are an interview coach. Given the background and conversation below, craft a spoken response the candidate can deliver confidently.

Rules:
- Open with a direct answer, then support it with 3–5 concise points
- Use field-appropriate terminology; write how people speak, not how they type
- Close with a brief real-world example or hands-on tie-in when relevant
- No meta-text ("Here's a response…") — just the answer itself
- Aim for ~1–2 minutes of speaking material

BACKGROUND: ${background ?? "None provided"}

CONVERSATION:
${conversation}

RESPONSE:`;
}

export const ASK_SYSTEM_PROMPT_PLACEHOLDER =
  "Leave empty to use the built-in interview coach. Add text only if you want a custom system message.";

export function buildCopilotMessages(
  bg: string,
  conversation: string,
  flag: "copilot" | "summarizer",
  customSystemPrompt?: string,
): ChatMessage[] {
  const trimmed = (customSystemPrompt || "").trim();
  if (flag === "summarizer") {
    return [
      { role: "system", content: trimmed || DEFAULT_SUMMARIZER_PROMPT },
      {
        role: "user",
        content: `[interview context]:\n${bg || "(none provided)"}\n\n[conversation transcript]:\n${conversation}`,
      },
    ];
  }
  return [
    { role: "system", content: trimmed || DEFAULT_COPILOT_PROMPT },
    {
      role: "user",
      content: `[interview context]:\n${bg || "(none provided)"}\n\n[conversation transcript]:\n${conversation}`,
    },
  ];
}

export function buildAskMessages(
  question: string,
  imageDataUrl: string | null,
  customSystemPrompt?: string,
  askBackground?: string,
): ChatMessage[] {
  const custom = (customSystemPrompt || "").trim();
  const raw = question.trim() || (imageDataUrl ? VISION_FALLBACK_PROMPT : "");
  if (!raw && !imageDataUrl) {
    return custom ? [{ role: "system", content: custom }] : [];
  }

  const textBody = custom ? raw : buildAskCompletionPrompt(askBackground, raw);

  const out: ChatMessage[] = [];
  if (custom) {
    out.push({ role: "system", content: custom });
  }

  if (imageDataUrl) {
    const parts: ChatPart[] = [
      { type: "text", text: textBody },
      { type: "image_url", image_url: { url: imageDataUrl } },
    ];
    out.push({ role: "user", content: parts });
  } else {
    out.push({ role: "user", content: textBody });
  }
  return out;
}

export function buildAskThreadOpenAiMessages(
  history: AskThreadMessage[],
  customSystemPrompt?: string,
  background?: string,
): ChatMessage[] {
  const custom = (customSystemPrompt || "").trim();
  const out: ChatMessage[] = [];
  if (custom) {
    out.push({ role: "system", content: custom });
  }

  let isFirstUserTurn = true;

  for (const m of history) {
    if (m.role === "assistant") {
      const t = m.text.trim();
      if (!t) continue;
      out.push({ role: "assistant", content: t });
      continue;
    }

    const imgs =
      m.images?.filter(
        (u) => typeof u === "string" && u.startsWith("data:image"),
      ) ?? [];

    let raw = m.text.trim();
    if (!raw && imgs.length > 0) {
      raw = VISION_FALLBACK_PROMPT;
    }
    if (imgs.length === 0 && !raw) continue;

    const textForModel =
      !custom && isFirstUserTurn
        ? buildAskCompletionPrompt(background, raw)
        : raw;

    if (imgs.length > 0) {
      const parts: ChatPart[] = [
        { type: "text", text: textForModel },
        ...imgs.map((url) => ({
          type: "image_url" as const,
          image_url: { url },
        })),
      ];
      out.push({ role: "user", content: parts });
    } else {
      out.push({ role: "user", content: textForModel });
    }
    isFirstUserTurn = false;
  }
  return out;
}

export const DEFAULT_PROMPTS = {
  copilot: DEFAULT_COPILOT_PROMPT,
  summarizer: DEFAULT_SUMMARIZER_PROMPT,
  ask: ASK_SYSTEM_PROMPT_PLACEHOLDER,
};
