"use client";

import {
  createAiObservabilityId,
  createAndStoreAiSessionId,
  getOrCreateAiSessionId,
} from "@/lib/ai-observability";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { humanizeError, scrubSecrets } from "@/lib/api-errors";
import { runByokCompletion } from "@/lib/byok-completion";
import { buildAskThreadOpenAiMessages } from "@/lib/openai-stream";
import { truncateContextForBudget } from "@/lib/prompt-context";
import {
  ASK_SYSTEM_PROMPT_KEY,
  readPrompt,
  readResponsePreferences,
} from "@/lib/prompt-storage";
import {
  type ChatPersistenceController,
  createChatPersistenceController,
} from "@/lib/session-persist";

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
  /** True when this assistant message stopped mid-stream due to a non-abort error. */
  interrupted?: boolean;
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
   * Read-at-send accessor for interview context (notes, resume, JD).
   * Evaluated only when sending a message so keystroke edits never trigger
   * AskChatProvider re-renders. Takes precedence over `background` when provided.
   */
  getBackground?: () => string;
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
  /** Re-run the last send (replaces the latest completed turn or retries a failed send). */
  regenerate: () => Promise<void>;
  canRegenerate: boolean;
}

const DEFAULT_SEND_CAP = 16;

/** Hard cap on the in-memory + persisted thread. */
const MAX_THREAD_MESSAGES = 40;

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
        ...(m.interrupted ? { interrupted: true } : {}),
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

function extractLastUserSend(
  history: ChatMessage[],
): { text: string; images?: string[] } | null {
  if (history.length < 2) return null;
  const tail = history[history.length - 1];
  const prev = history[history.length - 2];
  if (
    tail?.role === "assistant" &&
    !tail.pending &&
    prev?.role === "user" &&
    (prev.text.trim().length > 0 || (prev.images?.length ?? 0) > 0)
  ) {
    return {
      text: prev.text,
      images: prev.images?.length ? [...prev.images] : undefined,
    };
  }
  return null;
}

export function useAskChat(options: UseAskChatOptions = {}): UseAskChatHandle {
  const {
    storageKey,
    background = "",
    getBackground,
    getLiveContext,
    sendCap = DEFAULT_SEND_CAP,
  } = options;

  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    loadFromSession(storageKey),
  );
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canRegenerate, setCanRegenerate] = useState(() =>
    Boolean(extractLastUserSend(messages)),
  );

  const controllerRef = useRef<AbortController | null>(null);
  const aiSessionStorageKey = storageKey
    ? `${storageKey}:ai-session`
    : undefined;
  const aiSessionIdRef = useRef(
    getOrCreateAiSessionId(aiSessionStorageKey, "ask"),
  );
  const lastSendRef = useRef<{
    text: string;
    images?: string[];
    userMsgId?: string;
    assistantMsgId?: string;
  } | null>(extractLastUserSend(messages));
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const optsRef = useRef({
    background,
    getBackground,
    getLiveContext,
    sendCap,
    storageKey,
  });
  optsRef.current = {
    background,
    getBackground,
    getLiveContext,
    sendCap,
    storageKey,
  };

  const persistControllerRef = useRef<ChatPersistenceController | null>(null);
  if (!persistControllerRef.current) {
    persistControllerRef.current = createChatPersistenceController({
      writeItem: (key, value) => {
        if (typeof window === "undefined") return;
        sessionStorage.setItem(key, value);
      },
      removeItem: (key) => {
        if (typeof window === "undefined") return;
        sessionStorage.removeItem(key);
      },
    });
  }
  const hasMountedRef = useRef(false);

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    if (!storageKey || typeof window === "undefined") return;
    if (messages.length === 0) return;
    persistControllerRef.current?.sync(storageKey, messages, isLoading);
  }, [messages, isLoading, storageKey]);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    const flush = () => {
      persistControllerRef.current?.flushIfDirty(
        optsRef.current.storageKey,
        messagesRef.current,
      );
    };
    window.addEventListener("pagehide", flush);
    return () => {
      if (
        typeof window !== "undefined" &&
        typeof window.removeEventListener === "function"
      ) {
        window.removeEventListener("pagehide", flush);
      }
      flush();
    };
  }, []);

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
    messagesRef.current = [];
    setMessages([]);
    setError(null);
    setIsLoading(false);
    setCanRegenerate(false);
    lastSendRef.current = null;
    aiSessionIdRef.current = createAndStoreAiSessionId(
      aiSessionStorageKey,
      "ask",
    );
    persistControllerRef.current?.reset(optsRef.current.storageKey);
  }, [aiSessionStorageKey]);

  const restoreMessages = useCallback((incoming: ChatMessage[]) => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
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
    const restoredLastSend = extractLastUserSend(normalized);
    setCanRegenerate(Boolean(restoredLastSend));
    lastSendRef.current = restoredLastSend;
    persistControllerRef.current?.sync(
      optsRef.current.storageKey,
      normalized,
      false,
    );
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const runSend = useCallback(
    async (
      { text, images }: { text: string; images?: string[] },
      retryTarget?: { userMsgId?: string; assistantMsgId?: string },
    ) => {
      if (controllerRef.current) return;
      const trimmed = text.trim();
      const imageCount = images?.length ?? 0;
      const hasImages = imageCount > 0;
      if (!trimmed && !hasImages) return;

      const {
        background: staticBg,
        getBackground: readBackground,
        getLiveContext: readLiveContext,
        sendCap: cap,
      } = optsRef.current;
      const bg = readBackground ? readBackground() : staticBg;

      const current = messagesRef.current;
      const tail = current[current.length - 1];
      const prevTail = current[current.length - 2];
      const canReusePartialInPlace = Boolean(
        retryTarget?.assistantMsgId &&
          tail &&
          tail.id === retryTarget.assistantMsgId &&
          tail.role === "assistant" &&
          tail.text.trim().length > 0 &&
          prevTail &&
          prevTail.role === "user" &&
          (!retryTarget.userMsgId || prevTail.id === retryTarget.userMsgId),
      );

      let activeUserMsgId: string;
      let targetAssistantId: string;
      let historyForWire: ChatMessage[];

      if (canReusePartialInPlace && tail && prevTail) {
        activeUserMsgId = prevTail.id;
        targetAssistantId = tail.id;
        historyForWire = current.slice(0, current.length - 1);
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === targetAssistantId ? { ...msg, pending: true } : msg,
          ),
        );
      } else {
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
        activeUserMsgId = userMsg.id;
        targetAssistantId = assistantMsg.id;
        historyForWire = [...current, userMsg];
        setMessages((prev) => capThread([...prev, userMsg, assistantMsg]));
      }

      setError(null);
      setCanRegenerate(false);
      setIsLoading(true);

      const trimmedHistory = trimForServer(historyForWire, cap);
      const controller = new AbortController();
      controllerRef.current = controller;

      const surface =
        typeof window !== "undefined" && window.electronAPI
          ? "electron"
          : "web";

      let receivedFirstToken = false;
      let hasPartialText = canReusePartialInPlace;

      try {
        const customAskPrompt = readPrompt(ASK_SYSTEM_PROMPT_KEY);
        const responsePreferences = readResponsePreferences();

        await runByokCompletion({
          buildMessages: (compact) => {
            const hist = compact
              ? trimForServer(trimmedHistory, Math.min(cap, 6))
              : trimmedHistory;
            const effectiveBg = compact
              ? truncateContextForBudget(bg, 1500)
              : bg;
            const liveContext =
              readLiveContext?.(compact ? 1500 : undefined) || undefined;
            return buildAskThreadOpenAiMessages(
              hist,
              customAskPrompt || undefined,
              effectiveBg,
              liveContext,
              responsePreferences,
            );
          },
          onUpdate: (full) => {
            if (canReusePartialInPlace && !receivedFirstToken) {
              if (!full.trim()) return;
              receivedFirstToken = true;
            }
            if (full.trim().length > 0) {
              hasPartialText = true;
            }
            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === targetAssistantId
                  ? { ...msg, text: full, interrupted: undefined }
                  : msg,
              ),
            );
          },
          aiSessionId: aiSessionIdRef.current,
          aiTraceId: createAiObservabilityId("ask-trace"),
          aiSpanName: "ask_ai_completion",
          signal: controller.signal,
          flag: "ASK_AI",
          promptChars: trimmed.length,
          hasImage: hasImages,
          imageCount,
          surface,
        });

        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === targetAssistantId
              ? { ...msg, pending: false, interrupted: undefined }
              : msg,
          ),
        );
        lastSendRef.current = {
          text: trimmed,
          images: hasImages && images ? [...images] : undefined,
        };
        setCanRegenerate(true);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          setMessages((prev) => {
            const placeholder = prev.find((m) => m.id === targetAssistantId);
            if (!placeholder) return prev;
            if (placeholder.text.length === 0) {
              return prev.filter((m) => m.id !== targetAssistantId);
            }
            return prev.map((m) =>
              m.id === targetAssistantId ? { ...m, pending: false } : m,
            );
          });
          lastSendRef.current = {
            text: trimmed,
            images: hasImages && images ? [...images] : undefined,
          };
          setCanRegenerate(true);
        } else {
          const humanized =
            err instanceof Error
              ? scrubSecrets(humanizeError(err, { scope: "byok" }))
              : "Something went wrong.";
          setError(humanized || "Something went wrong. Please try again.");
          lastSendRef.current = {
            text: trimmed,
            images: hasImages && images ? [...images] : undefined,
            userMsgId: activeUserMsgId,
            assistantMsgId: hasPartialText ? targetAssistantId : undefined,
          };
          setCanRegenerate(true);
          setMessages((prev) => {
            const placeholder = prev.find((m) => m.id === targetAssistantId);
            if (!placeholder) return prev;
            if (placeholder.text.trim().length === 0) {
              return prev.filter((m) => m.id !== targetAssistantId);
            }
            return prev.map((m) =>
              m.id === targetAssistantId
                ? { ...m, pending: false, interrupted: true }
                : m,
            );
          });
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

  const send = useCallback(
    async (opts: { text: string; images?: string[] }) => {
      await runSend(opts);
    },
    [runSend],
  );

  const regenerate = useCallback(async () => {
    const current = messagesRef.current;
    const last: {
      text: string;
      images?: string[];
      userMsgId?: string;
      assistantMsgId?: string;
    } | null = lastSendRef.current ?? extractLastUserSend(current);
    if (!last || controllerRef.current) return;

    const matchesLast = (msg: ChatMessage | undefined) => {
      if (!msg || msg.role !== "user" || msg.text !== last.text) return false;
      return (
        (msg.images?.length ?? 0) === (last.images?.length ?? 0) &&
        (msg.images ?? []).every((img, idx) => img === last.images?.[idx])
      );
    };

    const tail = current[current.length - 1];
    const prevTail = current[current.length - 2];
    const hasPreservedPartial = Boolean(
      last.assistantMsgId &&
        tail &&
        tail.id === last.assistantMsgId &&
        tail.role === "assistant" &&
        tail.text.trim().length > 0 &&
        prevTail &&
        prevTail.role === "user" &&
        (!last.userMsgId || prevTail.id === last.userMsgId),
    );
    if (hasPreservedPartial) {
      await runSend(
        { text: last.text, images: last.images },
        { userMsgId: last.userMsgId, assistantMsgId: last.assistantMsgId },
      );
      return;
    }

    let trimmed = current;
    if (tail?.role === "assistant" && matchesLast(prevTail)) {
      trimmed = current.slice(0, -2);
    } else if (matchesLast(tail)) {
      trimmed = current.slice(0, -1);
    }
    if (trimmed !== current) {
      messagesRef.current = trimmed;
      setMessages(trimmed);
    }
    await runSend({ text: last.text, images: last.images });
  }, [runSend]);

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
