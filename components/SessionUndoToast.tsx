"use client";

import { RotateCcw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import { useDismissOnEscape } from "@/hooks/useDismissOnEscape";
import {
  type PendingUndoRecord,
  SESSION_UNDO_WINDOW_MS,
} from "@/lib/interview-memory";

function SessionUndoToastContent({
  pendingUndo,
  undoLastReset,
  dismissUndo,
}: {
  pendingUndo: PendingUndoRecord;
  undoLastReset: () => Promise<boolean>;
  dismissUndo: () => void;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const id = window.setInterval(tick, 100);
    return () => window.clearInterval(id);
  }, []);

  const remainingMs = Math.max(
    0,
    Math.min(SESSION_UNDO_WINDOW_MS, pendingUndo.expiresAt - nowMs),
  );
  const remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
  const progressPct = Math.max(
    0,
    Math.min(100, (remainingMs / SESSION_UNDO_WINDOW_MS) * 100),
  );

  const isResumeArchive = pendingUndo.snapshot.reason === "resume-session";
  const label = isResumeArchive
    ? pendingUndo.persistedToArchive
      ? "Previous session archived to History"
      : "Previous session archived (temporary backup)"
    : pendingUndo.persistedToArchive
      ? "Session archived to Notes"
      : "Session archived (temporary backup)";

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="session-undo-toast"
      data-clickable
      className="fixed bottom-5 left-1/2 z-50 w-full max-w-md -translate-x-1/2 px-4 animate-fade-in-scale"
    >
      <div className="relative overflow-hidden rounded-xl border border-border-strong bg-surface-elevated px-4 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.45)] flex items-center justify-between gap-4">
        <span className="truncate text-xs font-medium text-text-primary">
          {label}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => void undoLastReset()}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-semibold text-accent-text transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" aria-hidden />
            <span>Undo ({remainingSeconds}s)</span>
          </button>
          <button
            type="button"
            onClick={dismissUndo}
            aria-label="Dismiss notification"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface-active hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div
          aria-hidden
          className="absolute bottom-0 left-0 h-0.5 bg-accent transition-[width] duration-100 ease-linear"
          style={{ width: `${progressPct}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Floating 8-second undo toast displayed after an active session or live
 * transcript is archived and cleared.
 */
export function SessionUndoToast() {
  const { pendingUndo, undoLastReset, dismissUndo } = useCopilotSession();

  useDismissOnEscape(Boolean(pendingUndo), dismissUndo);

  if (!pendingUndo) return null;

  return (
    <SessionUndoToastContent
      key={`${pendingUndo.snapshot.id}:${pendingUndo.expiresAt}`}
      pendingUndo={pendingUndo}
      undoLastReset={undoLastReset}
      dismissUndo={dismissUndo}
    />
  );
}
