import { ipcMain } from "electron";

import type {
  ByokChatStreamArgs,
  ByokTestLlmArgs,
  ByokTestSttArgs,
  ByokTestSttResult,
  ByokTranscribeAudioArgs,
} from "../types";
import {
  ELECTRON_STORED_TOKEN_SENTINEL,
  type StoredProviderEndpoint,
  ensureByokConfigLoaded,
  resolveStoredDeepgramToken,
  resolveStoredLlmConfig,
  resolveStoredLlmConfigById,
  resolveStoredOpenAiSttConfig,
} from "./byok-store";

const {
  SSE_BUFFER_MAX,
  scrubSecrets,
  sanitizeApiKey,
  joinOpenAiUrl,
  buildDeepgramProjectsUrl,
  isOpenRouterHost,
  validateHttpUrl,
  validateHttpOrWsUrl,
  matchesHttpBaseUrl,
  formatProviderHttpError,
} = require("../../lib/byok-shared.mjs") as {
  SSE_BUFFER_MAX: number;
  scrubSecrets: (msg: string) => string;
  sanitizeApiKey: (raw: unknown) => string;
  joinOpenAiUrl: (base: string, suffix: string) => string;
  buildDeepgramProjectsUrl: (base: string) => string;
  isOpenRouterHost: (baseUrl: string) => boolean;
  validateHttpUrl: (raw: string) => boolean;
  validateHttpOrWsUrl: (raw: string) => boolean;
  matchesHttpBaseUrl: (candidateUrl: string, storedBaseUrl: string) => boolean;
  formatProviderHttpError: (status: number, rawBody: string) => string;
};

const TEST_LLM_TIMEOUT_MS = 15_000;
const TEST_STT_TIMEOUT_MS = 15_000;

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

      const url = joinOpenAiUrl(baseUrl, "/chat/completions");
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
          redirect: "error",
          signal: controller.signal,
        });

      try {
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
              const lower2 = errText.toLowerCase();
              if (
                lower2.includes("max_tokens") ||
                lower2.includes("max_completion_tokens")
              ) {
                res = await post(buildBody(null));
              } else {
                const msg = formatProviderHttpError(res.status, errText);
                sendChunk({ streamId, done: true, error: msg });
                return { ok: false as const, error: msg, aborted: false };
              }
            }
          } else {
            const msg = formatProviderHttpError(res.status, errText);
            sendChunk({ streamId, done: true, error: msg });
            return { ok: false as const, error: msg, aborted: false };
          }
        }

        if (!res.ok || !res.body) {
          let text = "";
          try {
            text = await res.text();
          } catch {
            /* ignore */
          }
          const msg = formatProviderHttpError(res.status, text);
          sendChunk({ streamId, done: true, error: msg });
          return { ok: false as const, error: msg, aborted: false };
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const processEvent = (eventStr: string): boolean => {
          if (!eventStr.trim()) return false;
          const lines = eventStr.split("\n");
          const dataLines = lines
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).replace(/^ /, ""));
          if (dataLines.length === 0) return false;
          const data = dataLines.join("\n").trim();
          if (data === "[DONE]") return true;
          try {
            const parsed = JSON.parse(data);
            const delta =
              parsed?.choices?.[0]?.delta?.content ??
              parsed?.choices?.[0]?.message?.content ??
              "";
            if (typeof delta === "string" && delta.length > 0) {
              sendChunk({ streamId, delta });
            }
          } catch {
            /* ignore non-JSON SSE keepalives */
          }
          return false;
        };

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              const tail = decoder.decode().replace(/\r\n/g, "\n");
              if (tail) buffer += tail;
              if (buffer.trim()) {
                processEvent(buffer);
              }
              break;
            }

            const chunkText = decoder
              .decode(value, { stream: true })
              .replace(/\r\n/g, "\n");
            buffer =
              buffer.endsWith("\r") && chunkText.startsWith("\n")
                ? `${buffer.slice(0, -1)}${chunkText}`
                : `${buffer}${chunkText}`;
            if (buffer.length > SSE_BUFFER_MAX) {
              throw new Error("SSE buffer overflow");
            }

            let sepIdx: number;
            while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
              const eventStr = buffer.slice(0, sepIdx);
              buffer = buffer.slice(sepIdx + 2);
              if (processEvent(eventStr)) {
                await reader.cancel().catch(() => {});
                sendChunk({ streamId, done: true });
                return { ok: true as const };
              }
            }
          }
        } finally {
          reader.releaseLock();
        }

        sendChunk({ streamId, done: true });
        return { ok: true as const };
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return { ok: false as const, error: "Aborted", aborted: true };
        }
        const msg = scrubSecrets(
          err instanceof Error ? err.message : String(err),
        );
        sendChunk({ streamId, done: true, error: msg });
        return { ok: false as const, error: msg, aborted: false };
      } finally {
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

    const post = (includeMaxTokens: boolean) =>
      fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "Reply with ok" }],
          ...(includeMaxTokens ? { max_completion_tokens: 16 } : {}),
          stream: false,
        }),
        redirect: "error",
        signal: controller.signal,
      });

    try {
      let res = await post(true);
      if (res.status === 400) {
        let bodyText = "";
        try {
          bodyText = await res.text();
        } catch {
          /* ignore */
        }
        if (bodyText.toLowerCase().includes("max_completion_tokens")) {
          res = await post(false);
        } else {
          const latencyMs = Math.max(0, Date.now() - t0);
          return {
            ok: false,
            status: res.status,
            latencyMs,
            message: formatProviderHttpError(res.status, bodyText),
          };
        }
      }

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
      const provider = args?.provider === "deepgram" ? "deepgram" : "openai";
      const baseUrl = String(args?.baseUrl || "").trim();
      const apiKey =
        provider === "deepgram"
          ? resolveEffectiveKey(args?.apiKey, resolveStoredDeepgramToken)
          : resolveEffectiveKey(args?.apiKey, () =>
              args?.useLlmKey
                ? resolveStoredLlmToken()
                : resolveStoredOpenAiSttToken(),
            );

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

      const form = new FormData();
      form.append("file", blob, fileName || "audio.webm");
      form.append("model", model);
      if (language) {
        form.append("language", language);
      }

      const url = joinOpenAiUrl(baseUrl, "/audio/transcriptions");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
          body: form,
          redirect: "error",
          signal: controller.signal,
        });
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

      if (!res.ok) {
        let detail = "";
        try {
          detail = await res.text();
        } catch {
          /* ignore */
        }
        const clean = scrubSecrets(detail).trim().slice(0, 180);
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Transcription API rejected your key (HTTP ${res.status}). Check Settings.`,
          );
        }
        throw new Error(
          clean
            ? `Transcription error (HTTP ${res.status}): ${clean}`
            : `Transcription error (HTTP ${res.status}).`,
        );
      }

      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const data = (await res.json()) as { text?: string };
        return {
          text: typeof data.text === "string" ? data.text.trim() : "",
        };
      }
      const text = await res.text();
      return { text: text.trim() };
    },
  );
}
