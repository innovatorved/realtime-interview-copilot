"use client";

import { memo } from "react";
import { TranscriptionLine } from "@/components/TranscriptionLine";
import type { TranscriptionSegment } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TranscriptionDisplayProps {
  segments: TranscriptionSegment[];
  /** Optional 0–2 active interim segments rendered after finalized history
   *  so interim updates never re-render finalized rows. */
  interimSegments?: readonly TranscriptionSegment[];
  focusedQuestion?: string;
  onAnswerLine?: (text: string) => void;
  className?: string;
  /**
   * Whether to expose ARIA live-log attributes on this container. Set to
   * `false` when already rendered inside a parent `role="log"` container
   * (e.g. `TranscriptionCard`) to avoid nested live regions.
   */
  liveRegion?: boolean;
}

/**
 * Only the most recent MAX_RENDERED segments are rendered. Older history
 * stays in state (for prompts/export/persistence) but is dropped from the
 * DOM so multi-hour sessions don't accumulate thousands of live nodes.
 * The cap is generous — far more than a user scrolls back through.
 */
const MAX_RENDERED = 300;

const MemoizedTranscriptionLine = memo(TranscriptionLine);

const FinalizedTranscriptionList = memo(function FinalizedTranscriptionList({
  segments,
  normalizedFocus,
  onAnswerLine,
}: {
  segments: readonly TranscriptionSegment[];
  normalizedFocus: string;
  onAnswerLine?: (text: string) => void;
}) {
  const rendered =
    segments.length > MAX_RENDERED ? segments.slice(-MAX_RENDERED) : segments;

  return (
    <>
      {rendered.map((segment) => (
        <MemoizedTranscriptionLine
          key={segment.id}
          segment={segment}
          isFocused={
            normalizedFocus.length > 0 &&
            segment.text.trim() === normalizedFocus
          }
          onAnswerLine={onAnswerLine}
        />
      ))}
    </>
  );
});

export function TranscriptionDisplay({
  segments,
  interimSegments,
  focusedQuestion,
  onAnswerLine,
  className,
  liveRegion = true,
}: TranscriptionDisplayProps) {
  const activeInterims = interimSegments ?? [];

  if (segments.length === 0 && activeInterims.length === 0) {
    return null;
  }

  const normalizedFocus = focusedQuestion?.trim() ?? "";

  return (
    <div
      role={liveRegion ? "log" : undefined}
      aria-live={liveRegion ? "polite" : undefined}
      aria-relevant={liveRegion ? "additions" : undefined}
      aria-label={liveRegion ? "Live transcript" : undefined}
      className={cn("w-full space-y-1.5", className)}
    >
      <FinalizedTranscriptionList
        segments={segments}
        normalizedFocus={normalizedFocus}
        onAnswerLine={onAnswerLine}
      />
      {activeInterims.map((segment) => (
        <MemoizedTranscriptionLine
          key={segment.id}
          segment={segment}
          isFocused={
            normalizedFocus.length > 0 &&
            segment.text.trim() === normalizedFocus
          }
          onAnswerLine={onAnswerLine}
        />
      ))}
    </div>
  );
}
