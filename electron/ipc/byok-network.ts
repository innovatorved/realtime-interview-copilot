import { ipcMain } from "electron";

import type {
  ByokChatStreamArgs,
  ByokTestLlmArgs,
  ByokTestSttArgs,
  ByokTestSttResult,
  ByokTranscribeAudioArgs,
  ReasoningEffort,
} from "../types";
import {
  ELECTRON_STORED_TOKEN_SENTINEL,
  type StoredProviderEndpoint,
  ensureByokConfigLoaded,
  resolveStoredDeepgramConfig,
  resolveStoredLlmConfig,
  resolveStoredLlmConfigById,
  resolveStoredOpenAiSttConfig,
} from "./byok-store";

const {
  scrubSecrets,
  sanitizeApiKey,
  joinOpenAiUrl,
  buildDeepgramProjectsUrl,
  validateHttpUrl,
  validateHttpOrWsUrl,
  matchesHttpBaseUrl,
  formatProviderHttpError,
  fetchWithTokenParamFallback,
  streamOpenAiChatCompletion,
  transcribeOpenAiAudio,
} = require("../../lib/byok-shared.mjs") as {
  scrubSecrets: (msg: string) => string;
  sanitizeApiKey: (raw: unknown) => string;
  joinOpenAiUrl: (base: string, suffix: string) => string;
  buildDeepgramProjectsUrl: (base: string) => string;
  validateHttpUrl: (raw: string) => boolean;
  validateHttpOrWsUrl: (raw: string) => boolean;
  matchesHttpBaseUrl: (candidateUrl: string, storedBaseUrl: string) => boolean;
  formatProviderHttpError: (status: number, rawBody: string) => string;
  fetchWithTokenParamFallback: (options: {
    url: string;
    model: string;
    maxTokens?: number;
    send: (
      tokenField: "max_completion_tokens" | "max_tokens" | null,
    ) => Promise<Response>;
  }) => Promise<{ response: Response; errorText?: string }>;
  streamOpenAiChatCompletion: (options: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: unknown[];
    onDelta: (delta: string) => void;
    maxTokens?: number;
    reasoningEffort?: ReasoningEffort;
    signal?: AbortSignal;
    redirect?: "follow" | "error" | "manual";
  }) => Promise<void>;
  transcribeOpenAiAudio: (options: {
    baseUrl: string;
    apiKey: string;
    model: string;
    blob: Blob;
    fileName?: string;
    language?: string;
    signal?: AbortSignal;
    redirect?: "follow" | "error" | "manual";
  }) => Promise<string>;
};

const TEST_LLM_TIMEOUT_MS = 15_000;
const TEST_STT_TIMEOUT_MS = 15_000;
export const CHAT_DELTA_COALESCE_INTERVAL_MS = 30;
export const CHAT_DELTA_COALESCE_MAX_CHARS = 4096;

export interface ChatDeltaCoalescer {
  push: (delta: string) => void;
  flush: () => void;
  cancel: () => void;
}

export interface ChatDeltaCoalescerOptions {
  onFlush: (delta: string) => void;
  intervalMs?: number;
  maxBufferedChars?: number;
  isCancelled?: () => boolean;
  now?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

/**
 * Leading-edge + trailing-timer string delta coalescer for BYOK chat IPC.
 *
 * - First non-empty delta flushes synchronously (zero timer delay for TTFT).
 * - Subsequent deltas within `intervalMs` accumulate in a per-stream buffer
 *   and flush either when the interval elapses or when buffered characters
 *   reach `maxBufferedChars`.
 * - `flush()` synchronously drains any remaining buffered text (normal end /
 *   non-abort error).
 * - `cancel()` immediately clears any pending timer and discards buffered text.
 */
export function createChatDeltaCoalescer({
  onFlush,
  intervalMs = CHAT_DELTA_COALESCE_INTERVAL_MS,
  maxBufferedChars = CHAT_DELTA_COALESCE_MAX_CHARS,
  isCancelled = () => false,
  now = () => Date.now(),
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
}: ChatDeltaCoalescerOptions): ChatDeltaCoalescer {
  let buffer = "";
  let lastFlushedAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeoutFn(timer);
      timer = null;
    }
  };

  const cancel = () => {
    cancelled = true;
    buffer = "";
    clearTimer();
  };

  const flushNow = () => {
    clearTimer();
    if (cancelled || isCancelled()) {
      cancel();
      return;
    }
    if (!buffer) return;
    const payload = buffer;
    buffer = "";
    lastFlushedAt = now();
    onFlush(payload);
  };

  return {
    push(delta: string) {
      if (cancelled || isCancelled()) {
        cancel();
        return;
      }
      if (!delta) return;

      buffer += delta;
      const elapsed = now() - lastFlushedAt;
      if (elapsed >= intervalMs || buffer.length >= maxBufferedChars) {
        flushNow();
        return;
      }

      if (timer === null) {
        const delay = Math.max(0, intervalMs - elapsed);
        timer = setTimeoutFn(() => {
          timer = null;
          flushNow();
        }, delay);
      }
    },
    flush() {
      flushNow();
    },
    cancel,
  };
}

type TranscribeAudioPayload = Omit<ByokTranscribeAudioArgs, "audioBytes"> & {
  audioBytes: Uint8Array | ArrayBuffer;
};

const activeStreams = new Map<
  string,
  { controller: AbortController; webContentsId: number }
>();
const hookedSenders = new Set<number>();

type ResolvedEndpointResult =
  | { ok: true; apiKey: string; baseUrl: string }
  | { ok: false; error: string };

function resolveBoundEndpoint(
  candidateKey: unknown,
  candidateBaseUrl: string,
  storedResolver: () => StoredProviderEndpoint | null,
  options: { allowOmittedKeyForStored: boolean; mismatchError: string },
): ResolvedEndpointResult {
  const cleanedKey = sanitizeApiKey(candidateKey);
  const wantsStored =
    cleanedKey === ELECTRON_STORED_TOKEN_SENTINEL ||
    (!cleanedKey && options.allowOmittedKeyForStored);

  if (wantsStored) {
    const stored = storedResolver();
    if (!stored || !validateHttpUrl(stored.baseUrl)) {
      return {
        ok: false,
        error: "Stored provider credentials are not configured.",
      };
    }
    if (
      candidateBaseUrl &&
      !matchesHttpBaseUrl(candidateBaseUrl, stored.baseUrl)
    ) {
      return { ok: false, error: options.mismatchError };
    }
    return { ok: true, apiKey: stored.token, baseUrl: stored.baseUrl };
  }

  if (!cleanedKey || !validateHttpUrl(candidateBaseUrl)) {
    return { ok: false, error: "" };
  }
  return { ok: true, apiKey: cleanedKey, baseUrl: candidateBaseUrl };
}

function ensureSenderCleanup(sender: Electron.WebContents): void {
  const wcId = sender.id;
  if (hookedSenders.has(wcId)) return;
  hookedSenders.add(wcId);
  sender.once("destroyed", () => {
    hookedSenders.delete(wcId);
    for (const [streamId, entry] of activeStreams.entries()) {
      if (entry.webContentsId === wcId) {
        entry.controller.abort();
        activeStreams.delete(streamId);
      }
    }
  });
}

export function registerByokNetworkIpc(): void {
  ipcMain.handle("byok:chat-abort", (_e, streamId: string) => {
    const entry = activeStreams.get(streamId);
    if (entry) {
      entry.controller.abort();
      activeStreams.delete(streamId);
    }
    return { ok: true as const };
  });

  ipcMain.handle(
    "byok:chat-stream",
    async (event, args: ByokChatStreamArgs) => {
      await ensureByokConfigLoaded();
      const streamId = String(args?.streamId || "").trim();
      const requestedBaseUrl = String(args?.baseUrl || "").trim();
      const model = String(args?.model || "").trim();
      const messages = Array.isArray(args?.messages) ? args.messages : [];
      const maxTokens = args?.maxTokens;
      const reasoningEffort = args?.reasoningEffort;

      const resolved = resolveBoundEndpoint(
        args?.apiKey,
        requestedBaseUrl,
        resolveStoredLlmConfig,
        {
          allowOmittedKeyForStored: true,
          mismatchError:
            "Requested base URL does not match the saved AI provider.",
        },
      );
      if (!streamId || !model || !resolved.ok) {
        return {
          ok: false as const,
          error:
            (!resolved.ok && resolved.error) || "Invalid LLM configuration.",
          aborted: false,
        };
      }
      const { apiKey, baseUrl } = resolved;

      ensureSenderCleanup(event.sender);
      const existing = activeStreams.get(streamId);
      if (existing) {
        existing.controller.abort();
        activeStreams.delete(streamId);
      }
      const controller = new AbortController();
      const entry = { controller, webContentsId: event.sender.id };
      activeStreams.set(streamId, entry);

      const sendChunk = (chunk: {
        streamId: string;
        delta?: string;
        done?: boolean;
        error?: string;
      }) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send("byok:chat-chunk", chunk);
        }
      };

      const coalescer = createChatDeltaCoalescer({
        onFlush: (delta) => sendChunk({ streamId, delta }),
        isCancelled: () =>
          controller.signal.aborted || event.sender.isDestroyed(),
      });
      const onAbort = () => coalescer.cancel();
      controller.signal.addEventListener("abort", onAbort, { once: true });

      try {
        await streamOpenAiChatCompletion({
          baseUrl,
          apiKey,
          model,
          messages,
          maxTokens,
          reasoningEffort,
          redirect: "error",
          signal: controller.signal,
          onDelta: (delta) => coalescer.push(delta),
        });

        if (controller.signal.aborted) {
          coalescer.cancel();
          return { ok: false as const, error: "Aborted", aborted: true };
        }

        coalescer.flush();
        sendChunk({ streamId, done: true });
        return { ok: true as const };
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          coalescer.cancel();
          return { ok: false as const, error: "Aborted", aborted: true };
        }
        coalescer.flush();
        const msg = scrubSecrets(
          err instanceof Error ? err.message : String(err),
        );
        sendChunk({ streamId, done: true, error: msg });
        return { ok: false as const, error: msg, aborted: false };
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
        coalescer.cancel();
        if (activeStreams.get(streamId) === entry) {
          activeStreams.delete(streamId);
        }
      }
    },
  );

  ipcMain.handle("byok:test-llm", async (_e, args: ByokTestLlmArgs) => {
    await ensureByokConfigLoaded();
    const requestedBaseUrl = String(args?.baseUrl || "").trim();
    const model = String(args?.model || "").trim();
    const resolved = resolveBoundEndpoint(
      args?.apiKey,
      requestedBaseUrl,
      () => resolveStoredLlmConfigById(args?.providerId),
      {
        allowOmittedKeyForStored: false,
        mismatchError:
          "Base URL does not match the saved provider. Enter an API key to test a different endpoint.",
      },
    );

    if (!model || !resolved.ok) {
      return {
        ok: false,
        message:
          (!resolved.ok && resolved.error) ||
          "Base URL, API key, and model name are required.",
      };
    }
    const { apiKey, baseUrl } = resolved;

    const url = joinOpenAiUrl(baseUrl, "/chat/completions");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TEST_LLM_TIMEOUT_MS);
    const t0 = Date.now();

    const testMaxTokens = 16;
    const post = (tokenField: "max_completion_tokens" | "max_tokens" | null) =>
      fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "Reply with ok" }],
          ...(tokenField ? { [tokenField]: testMaxTokens } : {}),
          stream: false,
        }),
        redirect: "error",
        signal: controller.signal,
      });

    try {
      const { response: res, errorText } = await fetchWithTokenParamFallback({
        url,
        model,
        maxTokens: testMaxTokens,
        send: post,
      });

      const latencyMs = Math.max(0, Date.now() - t0);
      if (res.ok) {
        await res.body?.cancel().catch(() => {});
        return {
          ok: true,
          status: res.status,
          latencyMs,
          message: `Connected (${latencyMs}ms)`,
        };
      }

      let bodyText = errorText ?? "";
      if (errorText === undefined) {
        try {
          bodyText = await res.text();
        } catch {
          /* ignore */
        }
      }
      return {
        ok: false,
        status: res.status,
        latencyMs,
        message: formatProviderHttpError(res.status, bodyText),
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - t0);
      if (controller.signal.aborted) {
        return {
          ok: false,
          latencyMs,
          message: "Connection test timed out after 15s.",
        };
      }
      const msg = scrubSecrets(
        err instanceof Error ? err.message : String(err),
      );
      return {
        ok: false,
        latencyMs,
        message: msg || "Failed to reach LLM provider.",
      };
    } finally {
      clearTimeout(timer);
    }
  });

  ipcMain.handle(
    "byok:test-stt",
    async (_e, args: ByokTestSttArgs): Promise<ByokTestSttResult> => {
      await ensureByokConfigLoaded();
      const provider = args?.provider === "deepgram" ? "deepgram" : "openai";
      const requestedBaseUrl = String(args?.baseUrl || "").trim();
      const resolved = resolveBoundEndpoint(
        args?.apiKey,
        requestedBaseUrl,
        () =>
          provider === "deepgram"
            ? resolveStoredDeepgramConfig()
            : args?.useLlmKey
              ? resolveStoredLlmConfig()
              : resolveStoredOpenAiSttConfig(),
        {
          allowOmittedKeyForStored: false,
          mismatchError:
            "Stored STT API key cannot be used with a different Base URL. Enter a key for this endpoint.",
        },
      );
      if (!resolved.ok) {
        return { ok: false, message: resolved.error };
      }
      const { apiKey, baseUrl } = resolved;

      const urlValid =
        provider === "deepgram"
          ? validateHttpOrWsUrl(baseUrl)
          : validateHttpUrl(baseUrl);

      if (!apiKey || !urlValid) {
        return {
          ok: false,
          message:
            provider === "deepgram"
              ? "Deepgram Base URL and API key are required."
              : "OpenAI STT Base URL and API key are required.",
        };
      }

      const targetUrl =
        provider === "deepgram"
          ? buildDeepgramProjectsUrl(baseUrl)
          : joinOpenAiUrl(baseUrl, "/models");
      const authHeader =
        provider === "deepgram" ? `Token ${apiKey}` : `Bearer ${apiKey}`;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TEST_STT_TIMEOUT_MS);
      const t0 = Date.now();

      try {
        const res = await fetch(targetUrl, {
          method: "GET",
          headers: {
            Authorization: authHeader,
          },
          redirect: "error",
          signal: controller.signal,
        });
        const latencyMs = Math.max(0, Date.now() - t0);

        if (res.ok) {
          await res.body?.cancel().catch(() => {});
          return {
            ok: true,
            status: res.status,
            latencyMs,
            message: `Connected (${latencyMs}ms)`,
          };
        }

        let bodyText = "";
        try {
          bodyText = await res.text();
        } catch {
          /* ignore */
        }
        return {
          ok: false,
          status: res.status,
          latencyMs,
          message: scrubSecrets(formatProviderHttpError(res.status, bodyText)),
        };
      } catch (err) {
        const latencyMs = Math.max(0, Date.now() - t0);
        if (controller.signal.aborted) {
          return {
            ok: false,
            latencyMs,
            message: "Speech-to-text connection test timed out after 15s.",
          };
        }
        const msg = scrubSecrets(
          err instanceof Error ? err.message : String(err),
        );
        return {
          ok: false,
          latencyMs,
          message: msg || "Failed to reach speech-to-text provider.",
        };
      } finally {
        clearTimeout(timer);
      }
    },
  );

  ipcMain.handle(
    "byok:transcribe-audio",
    async (_e, args: TranscribeAudioPayload) => {
      await ensureByokConfigLoaded();
      const requestedBaseUrl = String(args?.baseUrl || "").trim();
      const model = String(args?.model || "").trim();
      const language = args?.language ? String(args.language).trim() : "";
      const mimeType = String(args?.mimeType || "audio/webm").trim();
      const fileName = String(args?.fileName || "audio.webm").trim();

      const resolved = resolveBoundEndpoint(
        args?.apiKey,
        requestedBaseUrl,
        resolveStoredOpenAiSttConfig,
        {
          allowOmittedKeyForStored: true,
          mismatchError:
            "Requested STT base URL does not match the saved provider.",
        },
      );
      if (!model || !resolved.ok) {
        throw new Error(
          (!resolved.ok && resolved.error) || "Invalid STT configuration.",
        );
      }
      const { apiKey, baseUrl } = resolved;

      const rawBytes = args?.audioBytes;
      const view: Uint8Array<ArrayBuffer> =
        rawBytes instanceof Uint8Array && rawBytes.buffer instanceof ArrayBuffer
          ? new Uint8Array(
              rawBytes.buffer,
              rawBytes.byteOffset,
              rawBytes.byteLength,
            )
          : rawBytes instanceof ArrayBuffer
            ? new Uint8Array(rawBytes)
            : rawBytes instanceof Uint8Array
              ? new Uint8Array(rawBytes)
              : new Uint8Array(0);
      const blob = new Blob([view], { type: mimeType || "audio/webm" });

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        const text = await transcribeOpenAiAudio({
          baseUrl,
          apiKey,
          model,
          language,
          blob,
          fileName: fileName || "audio.webm",
          redirect: "error",
          signal: controller.signal,
        });
        return { text };
      } catch (err) {
        if (controller.signal.aborted) {
          throw new Error("Transcription request timed out after 30s.");
        }
        throw new Error(
          scrubSecrets(err instanceof Error ? err.message : String(err)),
        );
      } finally {
        clearTimeout(timeout);
      }
    },
  );
}
