import { trackAnalyticsException } from "@/lib/analytics";
import {
  classifyErrorCode,
  humanizeError,
  scrubSecrets,
} from "@/lib/api-errors";
import { getByok, safeHost } from "@/lib/byok-local";
import { isContextLengthError } from "@/lib/interview-memory";
import { type ChatMessage, streamChatCompletion } from "@/lib/openai-stream";
import {
  reportUsageTelemetry,
  type UsageTelemetryPayload,
} from "@/lib/session-tracking";
import { createStreamFlusher } from "@/lib/stream-flush";

export const MISSING_BYOK_CONFIG_ERROR =
  "Configure your OpenAI-compatible API key, base URL, and model in Settings.";

export interface ByokCompletionOptions {
  buildMessages: (compact: boolean) => ChatMessage[];
  onUpdate: (accumulated: string) => void;
  aiSessionId: string;
  aiTraceId: string;
  aiSpanName: string;
  signal?: AbortSignal;
  flag: UsageTelemetryPayload["flag"];
  promptChars: number;
  hasImage?: boolean;
  imageCount?: number;
  surface?: UsageTelemetryPayload["surface"];
}

export interface ByokCompletionDeps {
  getByok: typeof getByok;
  safeHost: typeof safeHost;
  streamChatCompletion: typeof streamChatCompletion;
  createStreamFlusher: typeof createStreamFlusher;
  isContextLengthError: typeof isContextLengthError;
  classifyErrorCode: typeof classifyErrorCode;
  scrubSecrets: typeof scrubSecrets;
  humanizeError: typeof humanizeError;
  reportUsageTelemetry: typeof reportUsageTelemetry;
  trackAnalyticsException: typeof trackAnalyticsException;
  now: () => number;
}

const DEFAULT_DEPS: ByokCompletionDeps = {
  getByok,
  safeHost,
  streamChatCompletion,
  createStreamFlusher,
  isContextLengthError,
  classifyErrorCode,
  scrubSecrets,
  humanizeError,
  reportUsageTelemetry,
  trackAnalyticsException,
  now: () => performance.now(),
};

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * Shared BYOK chat completion runner used by Ask AI and Copilot/Summarizer.
 *
 * Loads and validates BYOK settings, classifies the provider, streams flushed
 * output with a single compact-context retry on empty-output context-length
 * errors, reports usage telemetry and secret-scrubbed exception analytics, and
 * rethrows errors so callers retain control over UI state and abort cleanup.
 */
export async function runByokCompletion(
  options: ByokCompletionOptions,
  deps?: Partial<ByokCompletionDeps>,
): Promise<string> {
  const {
    buildMessages,
    onUpdate,
    aiSessionId,
    aiTraceId,
    aiSpanName,
    signal,
    flag,
    promptChars,
    hasImage = false,
    imageCount = 0,
    surface,
  } = options;

  const {
    getByok: loadByok,
    safeHost: resolveSafeHost,
    streamChatCompletion: streamCompletion,
    createStreamFlusher: makeStreamFlusher,
    isContextLengthError: checkContextLengthError,
    classifyErrorCode: classifyError,
    scrubSecrets: scrub,
    humanizeError: formatError,
    reportUsageTelemetry: emitUsageTelemetry,
    trackAnalyticsException: emitAnalyticsException,
    now,
  } = { ...DEFAULT_DEPS, ...deps };

  const t0 = now();
  let configuredModel = "";
  let configuredHost = "";
  let configuredProvider: "openai" | "openai_compatible" = "openai";
  let hasConfig = false;
  let accumulated = "";

  try {
    const cfg = await loadByok();
    const o = cfg.openai;
    if (!o?.token || !o.baseUrl || !o.modelName) {
      throw new Error(MISSING_BYOK_CONFIG_ERROR);
    }

    hasConfig = true;
    configuredModel = o.modelName;
    configuredHost = resolveSafeHost(o.baseUrl);
    configuredProvider =
      configuredHost === "api.openai.com" ? "openai" : "openai_compatible";

    const flusher = makeStreamFlusher(() => {
      onUpdate(accumulated);
    });

    const runStream = (messages: ChatMessage[]) =>
      streamCompletion({
        baseUrl: o.baseUrl,
        apiKey: o.token,
        model: o.modelName,
        messages,
        aiSessionId,
        aiTraceId,
        aiSpanName,
        signal,
        maxTokens: o.maxTokens,
        reasoningEffort: o.reasoningEffort,
        onDelta: (delta) => {
          if (delta) {
            accumulated += delta;
            flusher.schedule();
          }
        },
      });

    try {
      try {
        await runStream(buildMessages(false));
      } catch (streamErr) {
        if (accumulated.length === 0 && checkContextLengthError(streamErr)) {
          await runStream(buildMessages(true));
        } else {
          throw streamErr;
        }
      }
    } finally {
      flusher.flush();
      flusher.dispose();
    }

    emitUsageTelemetry({
      action: "completion",
      flag,
      provider: configuredProvider,
      model: configuredModel,
      host: configuredHost || null,
      promptChars,
      responseChars: accumulated.length,
      durationMs: Math.round(now() - t0),
      status: "ok",
      errorCode: null,
      hasImage,
      imageCount,
      surface,
    });

    return accumulated;
  } catch (err: unknown) {
    if (!isAbortError(err)) {
      try {
        const rawMessage =
          err instanceof Error
            ? err.message
            : formatError(err, { scope: "byok" });
        emitAnalyticsException(new Error(scrub(rawMessage)));
      } catch {
        // Never let telemetry failures bubble back into the completion flow.
      }

      if (hasConfig) {
        const code = classifyError(err);
        emitUsageTelemetry({
          action: "completion",
          flag,
          provider: configuredProvider,
          model: configuredModel,
          host: configuredHost || null,
          promptChars,
          responseChars: accumulated.length,
          durationMs: Math.round(now() - t0),
          status: code === "rate_limited" ? "rate_limited" : "error",
          errorCode: code,
          hasImage,
          imageCount,
          surface,
        });
      }
    }
    throw err;
  }
}
