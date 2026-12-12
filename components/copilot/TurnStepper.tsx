"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";

interface TurnStepperProps {
  turnsCount: number;
  activeTurnIndex: number;
  canGoPrev: boolean;
  canGoNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  compact?: boolean;
}

export function TurnStepper({
  turnsCount,
  activeTurnIndex,
  canGoPrev,
  canGoNext,
  onPrev,
  onNext,
  compact = false,
}: TurnStepperProps) {
  if (turnsCount <= 0) return null;
  const displayTurnNum = Math.min(Math.max(activeTurnIndex + 1, 1), turnsCount);

  if (compact) {
    return (
      <div
        role="group"
        aria-label="Turn history navigation"
        className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border-subtle/60 bg-surface-inset/70 px-1 py-0.5"
      >
        <button
          type="button"
          onClick={onPrev}
          disabled={!canGoPrev}
          aria-label="Previous answer"
          className="rounded p-0.5 text-text-secondary hover:text-text-primary disabled:opacity-35 cursor-pointer"
        >
          <ChevronLeft className="h-2.5 w-2.5" />
        </button>
        <span className="px-1 font-mono text-[9px] tabular-nums text-text-tertiary">
          {displayTurnNum}/{turnsCount}
        </span>
        <button
          type="button"
          onClick={onNext}
          disabled={!canGoNext}
          aria-label="Next answer"
          className="rounded p-0.5 text-text-secondary hover:text-text-primary disabled:opacity-35 cursor-pointer"
        >
          <ChevronRight className="h-2.5 w-2.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label="Turn history navigation"
      className="inline-flex items-center rounded-md border border-border-default bg-surface-inset px-1 py-0.5"
    >
      <button
        type="button"
        onClick={onPrev}
        disabled={!canGoPrev}
        title="Previous answer"
        aria-label="Previous answer"
        className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary disabled:pointer-events-none disabled:opacity-35 cursor-pointer"
      >
        <ChevronLeft className="h-3 w-3" />
        <span className="hidden sm:inline">Prev</span>
      </button>
      <span className="px-1.5 font-mono text-[10px] tabular-nums text-text-tertiary">
        {displayTurnNum} / {turnsCount}
      </span>
      <button
        type="button"
        onClick={onNext}
        disabled={!canGoNext}
        title="Next answer"
        aria-label="Next answer"
        className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary disabled:pointer-events-none disabled:opacity-35 cursor-pointer"
      >
        <span className="hidden sm:inline">Next</span>
        <ChevronRight className="h-3 w-3" />
      </button>
    </div>
  );
}
