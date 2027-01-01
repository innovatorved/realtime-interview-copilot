/**
 * Persistence scheduling helpers for Ask AI chat threads and interview context
 * drafts. Keeps synchronous JSON.stringify + sessionStorage.setItem off the
 * hot paths (30ms LLM stream flushes and per-keystroke draft edits).
 */

export const DRAFT_PERSIST_DEBOUNCE_MS = 500;

export interface PersistableChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  images?: string[];
  ts: number;
  pending?: boolean;
  interrupted?: boolean;
}

export interface ChatPersistenceOptions {
  writeItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  stringify?: (value: unknown) => string;
}

export interface ChatPersistenceController {
  /**
   * Persist when the thread is idle (not loading and no pending message).
   * While streaming, marks the thread dirty and defers serialization until
   * streaming finishes, aborts, fails, or flushes on pagehide/unmount.
   */
  sync: (
    key: string | undefined,
    messages: readonly PersistableChatMessage[],
    isLoading: boolean,
  ) => boolean;
  /** Synchronously serialize and write the current thread (stripping `pending`). */
  persistNow: (
    key: string | undefined,
    messages: readonly PersistableChatMessage[],
  ) => boolean;
  /** Flush pending state synchronously if the thread changed since last write. */
  flushIfDirty: (
    key: string | undefined,
    messages: readonly PersistableChatMessage[],
  ) => boolean;
  /** Clear persisted thread and reset the cached quota-exceeded flag. */
  reset: (key: string | undefined) => void;
  isQuotaExceeded: () => boolean;
  isDirty: () => boolean;
}

export function createChatPersistenceController(
  options: ChatPersistenceOptions,
): ChatPersistenceController {
  const { writeItem, removeItem, stringify = JSON.stringify } = options;

  let quotaExceeded = false;
  let dirty = false;

  const persistNow = (
    key: string | undefined,
    messages: readonly PersistableChatMessage[],
  ): boolean => {
    if (!key) return false;
    dirty = false;
    if (messages.length === 0) {
      try {
        removeItem(key);
      } catch {
        /* ignore */
      }
      return true;
    }

    if (quotaExceeded) {
      try {
        const textOnly = messages.map(
          ({ pending: _pending, images: _images, ...rest }) => rest,
        );
        writeItem(key, stringify(textOnly));
        return true;
      } catch {
        /* give up silently */
        return false;
      }
    }

    const persistable = messages.map(({ pending: _pending, ...rest }) => rest);
    try {
      writeItem(key, stringify(persistable));
      return true;
    } catch {
      quotaExceeded = true;
      try {
        const textOnly = messages.map(
          ({ pending: _pending, images: _images, ...rest }) => rest,
        );
        writeItem(key, stringify(textOnly));
        return true;
      } catch {
        /* give up silently */
        return false;
      }
    }
  };

  return {
    sync(key, messages, isLoading) {
      if (!key || messages.length === 0) return false;
      dirty = true;
      if (isLoading || messages.some((m) => m.pending)) {
        return false;
      }
      return persistNow(key, messages);
    },
    persistNow,
    flushIfDirty(key, messages) {
      if (!dirty) return false;
      return persistNow(key, messages);
    },
    reset(key) {
      quotaExceeded = false;
      dirty = false;
      if (!key) return;
      try {
        removeItem(key);
      } catch {
        /* ignore */
      }
    },
    isQuotaExceeded() {
      return quotaExceeded;
    },
    isDirty() {
      return dirty;
    },
  };
}

export interface DebouncedDraftWriterOptions {
  delayMs?: number;
  write: (payload: string) => void;
  stringify?: (value: unknown) => string;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface DebouncedDraftWriter<T> {
  schedule: (value: T) => void;
  flush: () => boolean;
  cancel: () => void;
  hasPendingWrite: () => boolean;
}

export function createDebouncedDraftWriter<T>(
  options: DebouncedDraftWriterOptions,
): DebouncedDraftWriter<T> {
  const {
    delayMs = DRAFT_PERSIST_DEBOUNCE_MS,
    write,
    stringify = JSON.stringify,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
  } = options;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingValue: T | null = null;
  let hasPending = false;

  const commit = (): boolean => {
    if (!hasPending) return false;
    const value = pendingValue;
    hasPending = false;
    pendingValue = null;
    try {
      write(stringify(value));
      return true;
    } catch {
      /* non-fatal */
      return false;
    }
  };

  return {
    schedule(value) {
      pendingValue = value;
      hasPending = true;
      if (timer !== null) {
        clearTimer(timer);
      }
      timer = setTimer(() => {
        timer = null;
        commit();
      }, delayMs);
    },
    flush() {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      return commit();
    },
    cancel() {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      hasPending = false;
      pendingValue = null;
    },
    hasPendingWrite() {
      return hasPending;
    },
  };
}
