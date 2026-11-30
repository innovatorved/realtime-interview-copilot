import posthog from "posthog-js";

/**
 * Manual AI Observability intentionally captures prompt and completion content
 * by default. Set this to true before shipping sensitive AI content.
 */
export const AI_OBSERVABILITY_PRIVACY_MODE = false;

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
    if (host.includes("x.ai")) return "xai";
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
    return url.toString();
  } catch {
    return baseUrl;
  }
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
}: AiGenerationCapture): void {
  if (typeof window === "undefined") return;

  try {
    const properties: Record<string, unknown> = {
      "$ai_trace_id": traceId,
      "$ai_session_id": sessionId,
      "$ai_span_name": spanName,
      "$ai_model": model,
      "$ai_provider": providerForBaseUrl(baseUrl),
      "$ai_base_url": safeBaseUrl(baseUrl),
      "$ai_latency": latencySeconds,
      "$ai_stream": true,
      ...(maxTokens ? { "$ai_max_tokens": maxTokens } : {}),
      ...(timeToFirstTokenSeconds !== undefined
        ? { "$ai_time_to_first_token": timeToFirstTokenSeconds }
        : {}),
      ...(error
        ? {
            "$ai_is_error": true,
            "$ai_error": AI_OBSERVABILITY_PRIVACY_MODE ? "AI request failed" : error,
          }
        : {}),
      ...(AI_OBSERVABILITY_PRIVACY_MODE
        ? {}
        : {
            "$ai_input": messages,
            "$ai_output_choices": [
              { role: "assistant", content: output },
            ],
          }),
    };
    posthog.capture("$ai_generation", properties);
  } catch {
    // Observability must never affect an LLM request or streamed response.
  }
}
