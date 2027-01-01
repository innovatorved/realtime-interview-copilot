"use client";

import { RotateCcw, X } from "lucide-react";
import {
  type FocusEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import { MAIN_CONTENT_ID } from "@/components/shell/PageMain";
import { Button } from "@/components/ui/button";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { useDismissOnEscape } from "@/hooks/useDismissOnEscape";
import { SESSION_UNDO_WINDOW_MS } from "@/lib/interview-memory";

function isFocusableElement(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if ("disabled" in el && (el as HTMLButtonElement).disabled) return false;
  return true;
}

function getArchiveLabel(
  isResumeArchive: boolean,
  persistedToArchive: boolean,
): string {
  if (isResumeArchive) {
    return persistedToArchive
      ? "Previous session archived to History"
      : "Previous session archived (temporary backup)";
  }
  return persistedToArchive
    ? "Session archived to Notes"
    : "Session archived (temporary backup)";
}

/**
 * Floating undo toast displayed after an active session or live transcript is
 * archived and cleared. Pauses on hover/focus, supports disabling the timeout
 * (WCAG 2.2 SC 2.2.1), announces status changes once through
 * LiveAnnouncerProvider (SC 4.1.3), and restores focus when dismissed while
 * focused (SC 2.4.3).
 */
export function SessionUndoToast() {
  const {
    pendingUndo,
    undoLastReset,
    dismissUndo,
    pauseUndo,
    resumeUndo,
    disableUndoTimeout,
  } = useCopilotSession();
  const announce = useLiveAnnouncement();
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const containerRef = useRef<HTMLDivElement>(null);
  const undoButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const isHoveredRef = useRef(false);
  const isFocusedRef = useRef(false);
  const wasFocusedInsideRef = useRef(false);
  const prevOpenRef = useRef(false);

  const restoreFocusIfInside = useCallback(() => {
    const activeEl =
      typeof document !== "undefined" ? document.activeElement : null;
    const isCurrentlyInside = Boolean(
      containerRef.current &&
        activeEl &&
        containerRef.current.contains(activeEl as Node),
    );
    if (!wasFocusedInsideRef.current && !isCurrentlyInside) {
      return;
    }

    wasFocusedInsideRef.current = false;
    isFocusedRef.current = false;

    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (isFocusableElement(prev)) {
      prev.focus();
      return;
    }

    if (typeof document !== "undefined") {
      const mainTarget =
        document.getElementById(MAIN_CONTENT_ID) ??
        document.querySelector("main");
      if (mainTarget instanceof HTMLElement) {
        mainTarget.focus();
      }
    }
  }, []);

  const handleDismiss = useCallback(() => {
    restoreFocusIfInside();
    dismissUndo();
  }, [dismissUndo, restoreFocusIfInside]);

  const handleUndo = useCallback(async () => {
    restoreFocusIfInside();
    const restored = await undoLastReset();
    if (restored) {
      announce("Session restored.");
    }
  }, [announce, restoreFocusIfInside, undoLastReset]);

  const handleKeepOpen = useCallback(() => {
    disableUndoTimeout();
    announce("Undo timer disabled. Notification will stay open.");
    undoButtonRef.current?.focus();
  }, [announce, disableUndoTimeout]);

  // Capture fallback focus target when the toast opens, and restore focus if
  // the toast closes (e.g. via expiration) while focus was inside it.
  useEffect(() => {
    const isOpen = Boolean(pendingUndo);
    if (isOpen && !prevOpenRef.current) {
      if (typeof document !== "undefined") {
        const active = document.activeElement;
        if (
          active &&
          typeof (active as HTMLElement).focus === "function" &&
          active !== document.body &&
          !containerRef.current?.contains(active)
        ) {
          previousFocusRef.current = active as HTMLElement;
        }
      }
    } else if (!isOpen && prevOpenRef.current) {
      restoreFocusIfInside();
      isHoveredRef.current = false;
      isFocusedRef.current = false;
      wasFocusedInsideRef.current = false;
      previousFocusRef.current = null;
    }
    prevOpenRef.current = isOpen;
  }, [pendingUndo, restoreFocusIfInside]);

  // Announce archive status once per archived snapshot through the root
  // LiveAnnouncerProvider instead of mutating a live region every second.
  const snapshotId = pendingUndo?.snapshot.id ?? null;
  const isResumeArchive = pendingUndo?.snapshot.reason === "resume-session";
  const persistedToArchive = pendingUndo?.persistedToArchive ?? false;
  useEffect(() => {
    if (!snapshotId) return;
    const statusLabel = getArchiveLabel(isResumeArchive, persistedToArchive);
    announce(`${statusLabel}. Undo available.`);
  }, [announce, isResumeArchive, persistedToArchive, snapshotId]);

  // Only tick UI countdown while actively counting down.
  const isCountingDown = Boolean(
    pendingUndo && !pendingUndo.paused && !pendingUndo.timeoutDisabled,
  );
  useEffect(() => {
    if (!isCountingDown) return;
    setNowMs(Date.now());
    const tick = () => setNowMs(Date.now());
    const id = window.setInterval(tick, 100);
    return () => window.clearInterval(id);
  }, [isCountingDown]);

  useDismissOnEscape(Boolean(pendingUndo), handleDismiss);

  if (!pendingUndo) return null;

  const isPaused = pendingUndo.paused;
  const isTimeoutDisabled = pendingUndo.timeoutDisabled;
  const windowMs = pendingUndo.windowMs || SESSION_UNDO_WINDOW_MS;
  const remainingMs = isTimeoutDisabled
    ? Number.POSITIVE_INFINITY
    : isPaused
      ? pendingUndo.remainingMs
      : Math.max(0, pendingUndo.expiresAt - nowMs);
  const remainingSeconds = isTimeoutDisabled
    ? null
    : Math.max(1, Math.ceil(remainingMs / 1000));
  const progressPct = isTimeoutDisabled
    ? 0
    : Math.max(0, Math.min(100, (remainingMs / windowMs) * 100));

  const label = getArchiveLabel(
    isResumeArchive,
    pendingUndo.persistedToArchive,
  );

  const undoLabel = isTimeoutDisabled
    ? "Undo"
    : isPaused
      ? `Undo (${remainingSeconds}s, paused)`
      : `Undo (${remainingSeconds}s)`;

  const handleMouseEnter = () => {
    isHoveredRef.current = true;
    if (!isPaused && !isTimeoutDisabled) {
      pauseUndo();
      announce("Undo timer paused.");
    }
  };

  const handleMouseLeave = () => {
    isHoveredRef.current = false;
    if (!isFocusedRef.current && isPaused && !isTimeoutDisabled) {
      resumeUndo();
    }
  };

  const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (!isFocusedRef.current) {
      const related = event.relatedTarget;
      if (
        related instanceof HTMLElement &&
        related !== document.body &&
        !event.currentTarget.contains(related)
      ) {
        previousFocusRef.current = related;
      }
    }
    isFocusedRef.current = true;
    wasFocusedInsideRef.current = true;
    if (!isPaused && !isTimeoutDisabled) {
      pauseUndo();
      announce("Undo timer paused.");
    }
  };

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      isFocusedRef.current = false;
      wasFocusedInsideRef.current = false;
      if (!isHoveredRef.current && isPaused && !isTimeoutDisabled) {
        resumeUndo();
      }
    }
  };

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label="Session archived notification"
      data-testid="session-undo-toast"
      data-clickable
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className="fixed bottom-5 left-1/2 z-50 w-full max-w-lg -translate-x-1/2 px-4 animate-fade-in-scale"
    >
      <div className="relative overflow-hidden rounded-xl border border-border-strong bg-surface-elevated px-4 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.45)] flex items-center justify-between gap-3">
        <span className="truncate text-xs font-medium text-text-primary">
          {label}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            ref={undoButtonRef}
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void handleUndo()}
            className="h-7 gap-1 px-2 text-xs font-semibold text-accent-text hover:bg-surface-active hover:text-accent-text hover:underline cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" aria-hidden />
            <span>{undoLabel}</span>
          </Button>
          {!isTimeoutDisabled && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleKeepOpen}
              className="h-7 px-2 text-xs text-text-secondary hover:bg-surface-active hover:text-text-primary cursor-pointer"
            >
              Keep open
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={handleDismiss}
            aria-label="Dismiss notification"
            className="text-text-tertiary hover:bg-surface-active hover:text-text-primary cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </div>
        {!isTimeoutDisabled && (
          <div
            aria-hidden
            className="absolute bottom-0 left-0 h-0.5 bg-accent transition-[width] duration-100 ease-linear"
            style={{ width: `${progressPct}%` }}
          />
        )}
      </div>
    </div>
  );
}
