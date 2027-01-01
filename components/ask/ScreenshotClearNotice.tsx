"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const SCREENSHOT_CLEAR_NOTICE_MS = 2_500;
export const NO_SCREENSHOTS_QUEUED_MESSAGE = "No screenshots queued";

/**
 * Manages a brief, auto-dismissing visual status notice for non-blocking
 * feedback (e.g. pressing Clear Screenshots when no screenshots are queued).
 */
export function useScreenshotClearNotice() {
  const [notice, setNotice] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearNotice = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setNotice(null);
  }, []);

  const showNotice = useCallback(
    (
      message = NO_SCREENSHOTS_QUEUED_MESSAGE,
      durationMs = SCREENSHOT_CLEAR_NOTICE_MS,
    ) => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      setNotice(message);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setNotice(null);
      }, durationMs);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return { notice, showNotice, clearNotice };
}

/**
 * Non-blocking floating status pill paired with `useLiveAnnouncement()`.
 * Marked `aria-hidden="true"` so screen readers announce once through the root
 * `LiveAnnouncerProvider` without duplicate announcements.
 */
export function ScreenshotClearNotice({ message }: { message: string | null }) {
  if (!message) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="clear-screenshots-notice"
      className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2 animate-fade-in-scale"
    >
      <div className="rounded-lg border border-border-strong bg-surface-elevated/95 px-3 py-1.5 text-xs font-medium text-text-primary shadow-[0_8px_24px_rgba(0,0,0,0.45)] backdrop-blur-md whitespace-nowrap">
        {message}
      </div>
    </div>
  );
}
