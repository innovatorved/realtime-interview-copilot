import posthog from "posthog-js";
import { scrubSecrets } from "@/lib/api-errors";

/**
 * AI Observability privacy mode is enabled by default so prompt/completion
 * payloads and raw error strings are omitted from PostHog events in standard
 * builds. Maintainers can explicitly opt in to content capture for
 * non-sensitive debugging by setting
 * `NEXT_PUBLIC_POSTHOG_AI_CAPTURE_CONTENT=true` at build time.
 */
export function isAiObservabilityPrivacyMode(
  captureContentFlag: string | undefined = process.env
    .NEXT_PUBLIC_POSTHOG_AI_CAPTURE_CONTENT,
): boolean {
  return captureContentFlag !== "true";
}

export const AI_OBSERVABILITY_PRIVACY_MODE =
  process.env.NEXT_PUBLIC_POSTHOG_AI_CAPTURE_CONTENT !== "true";

interface AiGenerationCapture {
  sessionId: string;
  traceId: string;
  spanName: string;
  model: string;
  baseUrl: string;
  messages: unknown[];
  output: string;
  latencySeconds: number;
  timeToFirstTokenSeconds?: number;
  maxTokens?: number;
  error?: string;
  privacyMode?: boolean;
}

export function createAiObservabilityId(scope: string): string {
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${scope}-${id}`;
}

export function getOrCreateAiSessionId(
  storageKey: string | undefined,
  scope: string,
): string {
  if (storageKey && typeof window !== "undefined") {
    try {
      const existing = sessionStorage.getItem(storageKey);
      if (existing) return existing;
    } catch {
      // Fall through to an in-memory session identifier.
    }
  }
  return createAndStoreAiSessionId(storageKey, scope);
}

export function createAndStoreAiSessionId(
  storageKey: string | undefined,
  scope: string,
): string {
  const sessionId = createAiObservabilityId(scope);
  if (storageKey && typeof window !== "undefined") {
    try {
      sessionStorage.setItem(storageKey, sessionId);
    } catch {
      // The generated identifier still groups this mounted conversation.
    }
  }
  return sessionId;
}

function providerForBaseUrl(baseUrl: string): string {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host.includes("openai.com")) return "openai";
    if (host.includes("openrouter.ai")) return "openrouter";
    if (host.includes("groq.com")) return "groq";
    if (host.includes("together.ai")) return "together";
    if (host.includes("fireworks.ai")) return "fireworks";
    if (host.includes("perplexity.ai")) return "perplexity";
    if (host.includes("cerebras.ai")) return "cerebras";
    if (host.includes("deepseek.com")) return "deepseek";
    if (host.includes("mistral.ai")) return "mistral";
    if (host === "x.ai" || host.endsWith(".x.ai")) return "xai";
    if (host.includes("ollama")) return "ollama";
    return host || "openai_compatible";
  } catch {
    return "openai_compatible";
  }
}

function safeBaseUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return scrubSecrets(baseUrl);
  }
}

function sanitizeMessagesForPostHog(messages: unknown[]): {
  sanitized: unknown[];
  imageCount: number;
} {
  let imageCount = 0;
  const sanitized = messages.map((msg) => {
    if (!msg || typeof msg !== "object") return msg;
    const record = msg as Record<string, unknown>;
    if (!Array.isArray(record.content)) return msg;
    const nextContent = record.content.map((part) => {
      if (!part || typeof part !== "object") return part;
      const p = part as Record<string, unknown>;
      if (
        p.type === "image_url" &&
        p.image_url &&
        typeof p.image_url === "object"
      ) {
        const url = (p.image_url as { url?: unknown }).url;
        if (typeof url === "string" && url.startsWith("data:image/")) {
          imageCount++;
          const semi = url.indexOf(";");
          const mime = semi > 5 ? url.slice(5, semi) : "image";
          const approxKb = Math.max(1, Math.round((url.length * 0.75) / 1024));
          return {
            type: "image_url",
            image_url: { url: `[inline ${mime} omitted: ~${approxKb}KB]` },
          };
        }
      }
      return part;
    });
    return { ...record, content: nextContent };
  });
  return { sanitized, imageCount };
}

export function captureAiGeneration({
  sessionId,
  traceId,
  spanName,
  model,
  baseUrl,
  messages,
  output,
  latencySeconds,
  timeToFirstTokenSeconds,
  maxTokens,
  error,
  privacyMode,
}: AiGenerationCapture): void {
  if (typeof window === "undefined") return;

  try {
    const effectivePrivacyMode = privacyMode ?? isAiObservabilityPrivacyMode();
    const { sanitized, imageCount } = sanitizeMessagesForPostHog(messages);
    const properties: Record<string, unknown> = {
      $ai_trace_id: traceId,
      $ai_session_id: sessionId,
      $ai_span_name: spanName,
      $ai_model: model,
      $ai_provider: providerForBaseUrl(baseUrl),
      $ai_base_url: safeBaseUrl(baseUrl),
      $ai_latency: latencySeconds,
      $ai_stream: true,
      ...(imageCount > 0 ? { $ai_image_count: imageCount } : {}),
      ...(maxTokens ? { $ai_max_tokens: maxTokens } : {}),
      ...(timeToFirstTokenSeconds !== undefined
        ? { $ai_time_to_first_token: timeToFirstTokenSeconds }
        : {}),
      ...(error
        ? {
            $ai_is_error: true,
            $ai_error: effectivePrivacyMode ? "AI request failed" : error,
          }
        : {}),
      ...(effectivePrivacyMode
        ? {}
        : {
            $ai_input: sanitized,
            $ai_output_choices: [{ role: "assistant", content: output }],
          }),
    };
    posthog.capture("$ai_generation", properties);
  } catch {
    // Observability must never affect an LLM request or streamed response.
  }
}
