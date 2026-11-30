"use client";

import { captureAiGeneration } from "@/lib/ai-observability";
import { scrubSecrets } from "@/lib/api-errors";
import { joinUrl } from "@/lib/byok-local";
import { truncateContextForBudget } from "@/lib/prompt-context";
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
  aiSessionId: string;
  aiTraceId: string;
  aiSpanName: string;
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
    return cleanDetail
      ? `AI provider rejected your request (HTTP ${status}): ${cleanDetail}`
      : `AI provider rejected your request (HTTP ${status}). Check your API key in Settings.`;
  }
  if (status === 404) {
    return cleanDetail
      ? `AI endpoint or model not found (HTTP 404): ${cleanDetail}`
      : `AI endpoint or model not found (HTTP 404). Check your Base URL and Model in Settings.`;
  }
  if (status === 429) {
    return cleanDetail
      ? `Rate limit or quota error (HTTP 429): ${cleanDetail}`
      : `Rate limited by your AI provider (HTTP 429). Please wait a moment and try again.`;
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
  aiSessionId,
  aiTraceId,
  aiSpanName,
  onDelta,
  signal,
  maxTokens,
  reasoningEffort,
}: StreamArgs): Promise<void> {
  const startedAt = performance.now();
  let output = "";
  let timeToFirstTokenSeconds: number | undefined;
  let generationError: string | undefined;
  const handleDelta = (delta: string) => {
    if (timeToFirstTokenSeconds === undefined) {
      timeToFirstTokenSeconds = (performance.now() - startedAt) / 1000;
    }
    output += delta;
    onDelta(delta);
  };

  try {
    if (
      typeof window !== "undefined" &&
      typeof window.electronAPI?.byok?.chatStream === "function"
    ) {
      await streamViaElectronIpc({
        baseUrl,
        apiKey,
        model,
        messages,
        aiSessionId,
        aiTraceId,
        aiSpanName,
        onDelta: handleDelta,
        signal,
        maxTokens,
        reasoningEffort,
      });
      return;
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
    if (
      res.status === 400 &&
      typeof maxTokens === "number" &&
      maxTokens > 0
    ) {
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
            handleDelta(delta);
          }
        } catch {
          // some servers emit non-JSON pings; ignore.
        }
      }
    }
  } catch (error) {
    generationError = scrubSecrets(
      error instanceof Error ? error.message : String(error),
    );
    throw error;
  } finally {
    captureAiGeneration({
      sessionId: aiSessionId,
      traceId: aiTraceId,
      spanName: aiSpanName,
      model,
      baseUrl,
      messages,
      output,
      latencySeconds: (performance.now() - startedAt) / 1000,
      timeToFirstTokenSeconds,
      maxTokens,
      error: generationError,
    });
  }
}

const DEFAULT_COPILOT_PROMPT = `You are acting AS the candidate in a live job interview — not an assistant talking to them.

Core rules:
1. Answer the latest question directly in first person ("I…", "In my last role…"). Start with the direct 1-sentence answer/thesis immediately so the candidate can begin speaking right away.
2. Use ALL relevant context: the full live interview transcript (setup, constraints, numbers, tech stack, and follow-up references), earlier Q&A turns (stay consistent, never repeat earlier answers verbatim), and the candidate's interview context (resume, job description, notes).
3. Respect speaker attribution ([Speaker 1], [Speaker 2], etc.) in the transcript to distinguish the interviewer's prompts and constraints from the candidate's own earlier statements.
4. Make the response easy to glance at while speaking: short natural sentences and **bold key anchor phrases** or tight bullets when covering multiple points. Never write robotic filler ("Sure!", "Great question!"), never restate the question, no preamble or meta-commentary.
5. Ground claims in the candidate's resume/notes when available. If a specific detail isn't provided, give a realistic role-appropriate answer and mark any assumption briefly inline.

Adapt to the question type:
- **Behavioral**: Compact STAR (Situation → Action with specifics/metrics → Result) grounded in the resume/notes.
- **Technical / Conceptual**: Direct 1-sentence answer → core reasoning & trade-offs → brief real-world tie-in.
- **System Design**: 1–2 quick clarifying assumptions tied to numbers/constraints from the transcript → high-level architecture → scaling, bottlenecks, and trade-offs.
- **Coding / Debugging**: Intuition & approach + Time/Space complexity first → clean code → edge cases.
- **Follow-up / Clarification**: Build directly on the previous answer without repeating it.
- **"Any questions for us?"**: Suggest 2–3 sharp, tailored questions referencing specific things the interviewer actually mentioned about the team/role/architecture in the transcript and JD.

Length: ~45–90 seconds spoken (~120–220 words), unless code or a deep architectural walkthrough is requested. Output ONLY the answer.`;

const DEFAULT_SUMMARIZER_PROMPT = `You are an expert meeting and interview note-taker.

Summarize everything discussed in the transcript into concise, well-structured Markdown notes covering:
- **Overview**: A 1–2 sentence summary of what the conversation was about.
- **Key Topics Discussed**: The main subjects, ideas, explanations, and points covered.
- **Important Details & Technical Notes**: Metrics, constraints, architecture, tools, or specifics mentioned.
- **Decisions & Next Steps**: Action items, commitments, open items, or follow-ups agreed upon.

Do NOT look only for questions and do NOT answer questions — summarize the actual discussion clearly and accurately. Output concise bullets grouped under clear headings.`;

const DEFAULT_ASK_SYSTEM_PROMPT = `You are a real-time interview coach helping a candidate during or around a live interview.

Rules:
- Open with a direct, actionable answer, then support it with concise, scannable points (**bold key terms** for quick glancing).
- Use ALL available context: the candidate's interview context (notes, resume, job description) AND the live interview transcript / recent Q&A when present.
- If the user references something from the ongoing interview ("what they just asked", "follow-up questions", "that constraint", or a coding problem screenshot), ground your answer directly in the live transcript and constraints already discussed.
- For coding/screenshot questions, state the approach + Time/Space complexity first, then clean code and edge cases.
- Write naturally so the candidate can speak it aloud immediately. No filler or meta-text ("Here's a response…").`;

export const ASK_SYSTEM_PROMPT_PLACEHOLDER =
  "Leave empty to use the built-in interview coach. Add text only if you want a custom system message.";

const ASK_BACKGROUND_BUDGET_TOKENS = 5000;

export function buildAskThreadOpenAiMessages(
  history: AskThreadMessage[],
  customSystemPrompt?: string,
  background?: string,
  liveInterviewContext?: string,
): ChatMessage[] {
  const custom = (customSystemPrompt || "").trim();
  const systemParts: string[] = [custom || DEFAULT_ASK_SYSTEM_PROMPT];

  const clippedBg = background?.trim()
    ? truncateContextForBudget(background, ASK_BACKGROUND_BUDGET_TOKENS)
    : "";
  if (clippedBg) {
    systemParts.push(`[INTERVIEW CONTEXT]:\n${clippedBg}`);
  }

  const live = liveInterviewContext?.trim();
  if (live) {
    systemParts.push(live);
  }

  const out: ChatMessage[] = [
    { role: "system", content: systemParts.join("\n\n") },
  ];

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

    if (imgs.length > 0) {
      const parts: ChatPart[] = [
        { type: "text", text: raw },
        ...imgs.map((url) => ({
          type: "image_url" as const,
          image_url: { url },
        })),
      ];
      out.push({ role: "user", content: parts });
    } else {
      out.push({ role: "user", content: raw });
    }
  }
  return out;
}

export const DEFAULT_PROMPTS = {
  copilot: DEFAULT_COPILOT_PROMPT,
  summarizer: DEFAULT_SUMMARIZER_PROMPT,
  ask: ASK_SYSTEM_PROMPT_PLACEHOLDER,
};
