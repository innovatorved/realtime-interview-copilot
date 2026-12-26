"use client";

import {
  createAiObservabilityId,
  createAndStoreAiSessionId,
  getOrCreateAiSessionId,
} from "@/lib/ai-observability";
import { trackAnalyticsException } from "@/lib/analytics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  classifyErrorCode,
  humanizeError,
  scrubSecrets,
} from "@/lib/api-errors";
import { getByok, safeHost } from "@/lib/byok-local";
import { isContextLengthError } from "@/lib/interview-memory";
import {
  buildAskThreadOpenAiMessages,
  streamChatCompletion,
} from "@/lib/openai-stream";
import { truncateContextForBudget } from "@/lib/prompt-context";
import {
  ASK_SYSTEM_PROMPT_KEY,
  readPrompt,
  readResponsePreferences,
} from "@/lib/prompt-storage";
import { reportUsageTelemetry } from "@/lib/session-tracking";
import { createStreamFlusher } from "@/lib/stream-flush";

/**
 * One turn in an Ask AI conversation.
 *
 * `pending` marks the assistant message that is currently streaming. The
 * UI uses this to show a typing indicator vs. a finished bubble. We never
 * persist `pending` to sessionStorage — a stale "pending" surviving a
 * reload would look like an interrupted stream forever.
 */
export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Data-URL screenshots attached to this turn. */
  images?: string[];
  ts: number;
  /** True while this assistant message is still being streamed. Stripped
   *  before persisting and never restored from storage. */
  pending?: boolean;
}

interface UseAskChatOptions {
  /**
   * Optional sessionStorage key for persisting the message thread across
   * reloads. Pass `undefined` to keep history purely in memory.
   */
  storageKey?: string;
  /**
   * Background / system context (notes, resume, JD). Always injected in the
   * system message so it persists across long threads and custom prompts.
   */
  background?: string;
  /**
   * Read-at-send accessor for live interview transcript + recent Q&A turns.
   * Evaluated only when sending a message so interim STT updates never
   * trigger chat re-renders.
   */
  getLiveContext?: (maxTokens?: number) => string;
  /**
   * Cap on the number of messages sent in the request payload. Older
   * entries are dropped pair-wise (always starting from a user message).
   */
  sendCap?: number;
}

export interface UseAskChatHandle {
  messages: ChatMessage[];
  /** True while an assistant message is still being streamed in. */
  isLoading: boolean;
  /** Convenience alias — same value as `isLoading`. */
  isStreaming: boolean;
  /** Most recent transport error, or null if everything's fine. */
  error: string | null;
  /**
   * Append a user message and stream the assistant's reply. No-op if a
   * stream is already in flight.
   */
  send: (opts: { text: string; images?: string[] }) => Promise<void>;
  /**
   * Abort the in-flight stream. If text has already streamed in, the
   * partial assistant message is kept (with `pending: false`); if no
   * text arrived, the empty placeholder bubble is removed.
   */
  abort: () => void;
  /** Clear the entire conversation and any pending stream. */
  reset: () => void;
  /** Replace the conversation thread with restored messages (undo or session resume). */
  restoreMessages: (messages: ChatMessage[]) => void;
  /** Clear just the last transport error without touching the message thread. */
  clearError: () => void;
  /** Retry the last failed send (same user message). */
  regenerate: () => Promise<void>;
  canRegenerate: boolean;
}

const DEFAULT_SEND_CAP = 16;

/** Hard cap on the in-memory + persisted thread. */
const MAX_THREAD_MESSAGES = 40;

/** Debounce window for sessionStorage writes. */
const PERSIST_DEBOUNCE_MS = 1000;

function generateId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function loadFromSession(key: string | undefined): ChatMessage[] {
  if (!key || typeof window === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m: unknown): m is ChatMessage =>
          !!m &&
          typeof m === "object" &&
          ((m as ChatMessage).role === "user" ||
            (m as ChatMessage).role === "assistant") &&
          typeof (m as ChatMessage).text === "string",
      )
      .map((m) => ({
        id: typeof m.id === "string" ? m.id : generateId(),
        role: m.role,
        text: m.text,
        images: Array.isArray(m.images)
          ? m.images.filter((x: unknown) => typeof x === "string")
          : undefined,
        ts: typeof m.ts === "number" ? m.ts : Date.now(),
      }))
      .slice(-MAX_THREAD_MESSAGES);
  } catch {
    return [];
  }
}

function trimForServer(history: ChatMessage[], cap: number): ChatMessage[] {
  if (history.length <= cap) return history;
  const dropped = history.slice(history.length - cap);
  if (dropped[0]?.role === "assistant") return dropped.slice(1);
  return dropped;
}

function capThread(history: ChatMessage[]): ChatMessage[] {
  return trimForServer(history, MAX_THREAD_MESSAGES);
}

export function useAskChat(options: UseAskChatOptions = {}): UseAskChatHandle {
  const {
    storageKey,
    background = "",
    getLiveContext,
    sendCap = DEFAULT_SEND_CAP,
  } = options;

  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    loadFromSession(storageKey),
  );
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canRegenerate, setCanRegenerate] = useState(false);

  const controllerRef = useRef<AbortController | null>(null);
  const aiSessionStorageKey = storageKey
    ? `${storageKey}:ai-session`
    : undefined;
  const aiSessionIdRef = useRef(
    getOrCreateAiSessionId(aiSessionStorageKey, "ask"),
  );
  const lastFailedSendRef = useRef<{ text: string; images?: string[] } | null>(
    null,
  );
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const optsRef = useRef({ background, getLiveContext, sendCap, storageKey });
  optsRef.current = { background, getLiveContext, sendCap, storageKey };

  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const writePersist = useCallback((key: string | undefined) => {
    if (!key || typeof window === "undefined") return;
    if (messagesRef.current.length === 0) {
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* ignore */
      }
      return;
    }
    const persistable = messagesRef.current.map(
      ({ pending: _pending, ...rest }) => rest,
    );
    try {
      sessionStorage.setItem(key, JSON.stringify(persistable));
    } catch {
      try {
        const textOnly = messagesRef.current.map(
          ({ pending: _pending, images: _images, ...rest }) => rest,
        );
        sessionStorage.setItem(key, JSON.stringify(textOnly));
      } catch {
        /* give up silently */
      }
    }
  }, []);

  useEffect(() => {
    if (!storageKey || typeof window === "undefined") return;
    if (messages.length === 0) return;
    if (persistTimerRef.current !== null) return;
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null;
      writePersist(storageKey);
    }, PERSIST_DEBOUNCE_MS);
  }, [messages, storageKey, writePersist]);

  useEffect(() => {
    return () => {
      if (persistTimerRef.current !== null) {
        clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      writePersist(optsRef.current.storageKey);
    };
  }, [writePersist]);

  useEffect(
    () => () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    },
    [],
  );

  const abort = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
    setIsLoading(false);
  }, []);

  const reset = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
    if (persistTimerRef.current !== null) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    messagesRef.current = [];
    setMessages([]);
    setError(null);
    setIsLoading(false);
    setCanRegenerate(false);
    lastFailedSendRef.current = null;
    aiSessionIdRef.current = createAndStoreAiSessionId(
      aiSessionStorageKey,
      "ask",
    );
    const key = optsRef.current.storageKey;
    if (key && typeof window !== "undefined") {
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* ignore */
      }
    }
  }, [aiSessionStorageKey]);

  const restoreMessages = useCallback(
    (incoming: ChatMessage[]) => {
      if (controllerRef.current) {
        controllerRef.current.abort();
        controllerRef.current = null;
      }
      if (persistTimerRef.current !== null) {
        clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      const normalized = capThread(
        incoming
          .filter(
            (m): m is ChatMessage =>
              !!m &&
              typeof m === "object" &&
              (m.role === "user" || m.role === "assistant") &&
              typeof m.text === "string",
          )
          .map(({ pending: _pending, ...rest }) => ({
            ...rest,
            id: typeof rest.id === "string" && rest.id ? rest.id : generateId(),
            ts: typeof rest.ts === "number" ? rest.ts : Date.now(),
          })),
      );
      messagesRef.current = normalized;
      setMessages(normalized);
      setError(null);
      setIsLoading(false);
      setCanRegenerate(false);
      lastFailedSendRef.current = null;
      writePersist(optsRef.current.storageKey);
    },
    [writePersist],
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const send = useCallback(
    async ({ text, images }: { text: string; images?: string[] }) => {
      if (controllerRef.current) return;
      const trimmed = text.trim();
      const imageCount = images?.length ?? 0;
      const hasImages = imageCount > 0;
      if (!trimmed && !hasImages) return;

      const {
        background: bg,
        getLiveContext: readLiveContext,
        sendCap: cap,
      } = optsRef.current;

      const now = Date.now();
      const userMsg: ChatMessage = {
        id: generateId(),
        role: "user",
        text: trimmed,
        images: hasImages && images ? [...images] : undefined,
        ts: now,
      };
      const assistantMsg: ChatMessage = {
        id: generateId(),
        role: "assistant",
        text: "",
        ts: now + 1,
        pending: true,
      };

      const historyForWire = [...messagesRef.current, userMsg];

      setMessages((prev) => capThread([...prev, userMsg, assistantMsg]));
      setError(null);
      setCanRegenerate(false);
      setIsLoading(true);

      const trimmedHistory = trimForServer(historyForWire, cap);
      const controller = new AbortController();
      controllerRef.current = controller;

      const t0 = performance.now();
      const surface =
        typeof window !== "undefined" && window.electronAPI
          ? "electron"
          : "web";

      let configuredModel = "";
      let configuredHost = "";
      let configuredProvider: "openai" | "openai_compatible" = "openai";
      let hasConfig = false;
      let full = "";

      try {
        const cfg = await getByok();
        const o = cfg.openai;
        if (!o?.token || !o.baseUrl || !o.modelName) {
          throw new Error(
            "Configure your OpenAI-compatible API key, base URL, and model in Settings.",
          );
        }

        hasConfig = true;
        configuredModel = o.modelName;
        configuredHost = safeHost(o.baseUrl);
        configuredProvider =
          configuredHost === "api.openai.com" ? "openai" : "openai_compatible";

        const customAskPrompt = readPrompt(ASK_SYSTEM_PROMPT_KEY);
        const responsePreferences = readResponsePreferences();
        const buildMessages = (compact: boolean) => {
          const hist = compact
            ? trimForServer(trimmedHistory, Math.min(cap, 6))
            : trimmedHistory;
          const effectiveBg = compact ? truncateContextForBudget(bg, 1500) : bg;
          const liveContext =
            readLiveContext?.(compact ? 1500 : undefined) || undefined;
          return buildAskThreadOpenAiMessages(
            hist,
            customAskPrompt || undefined,
            effectiveBg,
            liveContext,
            responsePreferences,
          );
        };

        const aiTraceId = createAiObservabilityId("ask-trace");
        const flusher = createStreamFlusher(() => {
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === assistantMsg.id ? { ...msg, text: full } : msg,
            ),
          );
        });
        const runStream = (openAiMessages: ReturnType<typeof buildMessages>) =>
          streamChatCompletion({
            baseUrl: o.baseUrl,
            apiKey: o.token,
            model: o.modelName,
            messages: openAiMessages,
            aiSessionId: aiSessionIdRef.current,
            aiTraceId,
            aiSpanName: "ask_ai_completion",
            signal: controller.signal,
            maxTokens: o.maxTokens,
            reasoningEffort: o.reasoningEffort,
            onDelta: (delta) => {
              if (delta) {
                full += delta;
                flusher.schedule();
              }
            },
          });

        try {
          try {
            await runStream(buildMessages(false));
          } catch (streamErr) {
            if (full.length === 0 && isContextLengthError(streamErr)) {
              await runStream(buildMessages(true));
            } else {
              throw streamErr;
            }
          }
        } finally {
          flusher.flush();
          flusher.dispose();
        }

        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === assistantMsg.id ? { ...msg, pending: false } : msg,
          ),
        );
        lastFailedSendRef.current = null;
        setCanRegenerate(false);

        reportUsageTelemetry({
          action: "completion",
          flag: "ASK_AI",
          provider: configuredProvider,
          model: configuredModel,
          host: configuredHost || null,
          promptChars: trimmed.length,
          responseChars: full.length,
          durationMs: Math.round(performance.now() - t0),
          status: "ok",
          errorCode: null,
          hasImage: hasImages,
          imageCount,
          surface,
        });
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          setMessages((prev) => {
            const placeholder = prev.find((m) => m.id === assistantMsg.id);
            if (!placeholder) return prev;
            if (placeholder.text.length === 0) {
              return prev.filter((m) => m.id !== assistantMsg.id);
            }
            return prev.map((m) =>
              m.id === assistantMsg.id ? { ...m, pending: false } : m,
            );
          });
        } else {
          const humanized =
            err instanceof Error
              ? scrubSecrets(humanizeError(err, { scope: "byok" }))
              : "Something went wrong.";
          setError(humanized || "Something went wrong. Please try again.");
          lastFailedSendRef.current = {
            text: trimmed,
            images: hasImages ? images : undefined,
          };
          setCanRegenerate(true);
          setMessages((prev) => prev.filter((m) => m.id !== assistantMsg.id));
          try {
            const safeErr =
              err instanceof Error
                ? new Error(scrubSecrets(err.message))
                : new Error(humanized);
            trackAnalyticsException(safeErr);
          } catch {
            // Never let telemetry failures bubble back into the chat flow.
          }

          if (hasConfig) {
            const code = classifyErrorCode(err);
            reportUsageTelemetry({
              action: "completion",
              flag: "ASK_AI",
              provider: configuredProvider,
              model: configuredModel,
              host: configuredHost || null,
              promptChars: trimmed.length,
              responseChars: full.length,
              durationMs: Math.round(performance.now() - t0),
              status: code === "rate_limited" ? "rate_limited" : "error",
              errorCode: code,
              hasImage: hasImages,
              imageCount,
              surface,
            });
          }
        }
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setIsLoading(false);
        }
      }
    },
    [],
  );

  const regenerate = useCallback(async () => {
    const last = lastFailedSendRef.current;
    if (!last || controllerRef.current) return;
    const current = messagesRef.current;
    const tail = current[current.length - 1];
    const sameImages =
      (tail?.images?.length ?? 0) === (last.images?.length ?? 0) &&
      (tail?.images ?? []).every((img, idx) => img === last.images?.[idx]);
    if (tail && tail.role === "user" && tail.text === last.text && sameImages) {
      const trimmed = current.slice(0, -1);
      messagesRef.current = trimmed;
      setMessages(trimmed);
    }
    await send(last);
  }, [send]);

  return useMemo<UseAskChatHandle>(
    () => ({
      messages,
      isLoading,
      isStreaming: isLoading,
      error,
      send,
      abort,
      reset,
      restoreMessages,
      clearError,
      regenerate,
      canRegenerate,
    }),
    [
      messages,
      isLoading,
      error,
      send,
      abort,
      reset,
      restoreMessages,
      clearError,
      regenerate,
      canRegenerate,
    ],
  );
}
