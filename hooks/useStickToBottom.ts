"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface StickToBottom {
  ref: React.RefObject<HTMLDivElement | null>;
  stickToBottomRef: React.RefObject<boolean>;
  showLatest: boolean;
  handleScroll: () => void;
  scrollToLatest: () => void;
}

/**
 * Keeps a scroll container pinned to the bottom as content streams in, unless
 * the user scrolls up to read. `showLatest` is true while the user has drifted
 * away from the bottom so callers can offer a "jump to latest" affordance.
 */
export function useStickToBottom(
  trigger: unknown,
  threshold = 48,
  minOverflow = 80,
): StickToBottom {
  const ref = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const ignoreScrollUntilRef = useRef(0);
  const [showLatest, setShowLatest] = useState(false);

  // The dep below exists to re-run this effect on every streaming update;
  // the body reads state only through refs, which exhaustive-deps can't see.
  // biome-ignore lint/correctness/useExhaustiveDependencies: trigger drives re-run, not body reads
  useEffect(() => {
    if (!trigger) return;
    const el = ref.current;
    if (!el || !stickToBottomRef.current) return;
    if (typeof requestAnimationFrame !== "function") {
      el.scrollTop = el.scrollHeight;
      return;
    }
    const frameId = requestAnimationFrame(() => {
      const currentEl = ref.current;
      if (currentEl && stickToBottomRef.current) {
        currentEl.scrollTop = currentEl.scrollHeight;
      }
    });
    return () => {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frameId);
      }
    };
  }, [trigger]);

  const handleScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom < threshold;
    if (!atBottom && Date.now() < ignoreScrollUntilRef.current) {
      return;
    }
    stickToBottomRef.current = atBottom;
    setShowLatest(!atBottom && el.scrollHeight > el.clientHeight + minOverflow);
  }, [minOverflow, threshold]);

  const scrollToLatest = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    ignoreScrollUntilRef.current = Date.now() + 450;
    stickToBottomRef.current = true;
    setShowLatest(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);

  return { ref, stickToBottomRef, showLatest, handleScroll, scrollToLatest };
}
