"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

export type LiveAnnouncementPoliteness = "polite" | "assertive";

export interface LiveAnnouncementOptions {
  politeness?: LiveAnnouncementPoliteness;
  /**
   * Milliseconds after which the live region text is automatically cleared so
   * stale status text does not linger in the screen reader virtual cursor.
   * Pass `0` to disable auto-clearing. Defaults to `5000`.
   */
  clearAfterMs?: number;
}

export type AnnounceFn = (
  message: string,
  politenessOrOptions?: LiveAnnouncementPoliteness | LiveAnnouncementOptions,
) => void;

type Listener = (
  message: string,
  politeness: LiveAnnouncementPoliteness,
  clearAfterMs: number,
) => void;

const DEFAULT_CLEAR_AFTER_MS = 5000;
const REANNOUNCE_DELAY_MS = 20;

const NOOP_ANNOUNCE: AnnounceFn = () => {};

const LiveAnnouncerContext = createContext<AnnounceFn>(NOOP_ANNOUNCE);

function resolveOptions(
  politenessOrOptions?: LiveAnnouncementPoliteness | LiveAnnouncementOptions,
): { politeness: LiveAnnouncementPoliteness; clearAfterMs: number } {
  if (typeof politenessOrOptions === "string") {
    return {
      politeness: politenessOrOptions,
      clearAfterMs: DEFAULT_CLEAR_AFTER_MS,
    };
  }
  return {
    politeness: politenessOrOptions?.politeness ?? "polite",
    clearAfterMs: politenessOrOptions?.clearAfterMs ?? DEFAULT_CLEAR_AFTER_MS,
  };
}

function LiveAnnouncerRegions({
  subscribe,
}: {
  subscribe: (listener: Listener) => () => void;
}) {
  const [politeMessage, setPoliteMessage] = useState("");
  const [assertiveMessage, setAssertiveMessage] = useState("");

  const timersRef = useRef<{
    politeSet: ReturnType<typeof setTimeout> | null;
    politeClear: ReturnType<typeof setTimeout> | null;
    assertiveSet: ReturnType<typeof setTimeout> | null;
    assertiveClear: ReturnType<typeof setTimeout> | null;
  }>({
    politeSet: null,
    politeClear: null,
    assertiveSet: null,
    assertiveClear: null,
  });

  useEffect(() => {
    const clearChannelTimers = (politeness: LiveAnnouncementPoliteness) => {
      if (politeness === "polite") {
        if (timersRef.current.politeSet !== null) {
          clearTimeout(timersRef.current.politeSet);
          timersRef.current.politeSet = null;
        }
        if (timersRef.current.politeClear !== null) {
          clearTimeout(timersRef.current.politeClear);
          timersRef.current.politeClear = null;
        }
      } else {
        if (timersRef.current.assertiveSet !== null) {
          clearTimeout(timersRef.current.assertiveSet);
          timersRef.current.assertiveSet = null;
        }
        if (timersRef.current.assertiveClear !== null) {
          clearTimeout(timersRef.current.assertiveClear);
          timersRef.current.assertiveClear = null;
        }
      }
    };

    const unsubscribe = subscribe((rawMessage, politeness, clearAfterMs) => {
      const trimmed = rawMessage.trim();
      const setTarget =
        politeness === "assertive" ? setAssertiveMessage : setPoliteMessage;

      clearChannelTimers(politeness);

      // Clear first so consecutive identical announcements (e.g. clicking Copy
      // twice in a row) still produce a fresh DOM mutation for VoiceOver/NVDA.
      setTarget("");

      if (!trimmed) {
        return;
      }

      const setTimer = setTimeout(() => {
        setTarget(trimmed);
        if (politeness === "polite") {
          timersRef.current.politeSet = null;
        } else {
          timersRef.current.assertiveSet = null;
        }

        if (clearAfterMs > 0) {
          const clearTimer = setTimeout(() => {
            setTarget("");
            if (politeness === "polite") {
              timersRef.current.politeClear = null;
            } else {
              timersRef.current.assertiveClear = null;
            }
          }, clearAfterMs);

          if (politeness === "polite") {
            timersRef.current.politeClear = clearTimer;
          } else {
            timersRef.current.assertiveClear = clearTimer;
          }
        }
      }, REANNOUNCE_DELAY_MS);

      if (politeness === "polite") {
        timersRef.current.politeSet = setTimer;
      } else {
        timersRef.current.assertiveSet = setTimer;
      }
    });

    return () => {
      unsubscribe();
      clearChannelTimers("polite");
      clearChannelTimers("assertive");
    };
  }, [subscribe]);

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-live-announcer="polite"
        className="sr-only"
      >
        {politeMessage}
      </div>
      <div
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        data-live-announcer="assertive"
        className="sr-only"
      >
        {assertiveMessage}
      </div>
    </>
  );
}

/**
 * Root-mounted provider that keeps persistent polite and assertive ARIA live
 * regions in the DOM so transient status notices announce reliably in VoiceOver
 * and NVDA without moving focus or re-rendering consumer subtrees.
 */
export function LiveAnnouncerProvider({ children }: { children: ReactNode }) {
  const listenerRef = useRef<Listener | null>(null);

  const subscribe = useCallback((listener: Listener) => {
    listenerRef.current = listener;
    return () => {
      if (listenerRef.current === listener) {
        listenerRef.current = null;
      }
    };
  }, []);

  const announce = useCallback<AnnounceFn>((message, politenessOrOptions) => {
    const { politeness, clearAfterMs } = resolveOptions(politenessOrOptions);
    listenerRef.current?.(message, politeness, clearAfterMs);
  }, []);

  return (
    <LiveAnnouncerContext.Provider value={announce}>
      {children}
      <LiveAnnouncerRegions subscribe={subscribe} />
    </LiveAnnouncerContext.Provider>
  );
}

/**
 * Returns a stable `announce(message, politenessOrOptions?)` callback backed by
 * the root `LiveAnnouncerProvider`. Falls back to a safe no-op when rendered
 * outside a provider (e.g. in isolated unit tests).
 */
export function useLiveAnnouncement(): AnnounceFn {
  return useContext(LiveAnnouncerContext);
}
