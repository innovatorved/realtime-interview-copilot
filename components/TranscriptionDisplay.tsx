"use client";

import { memo } from "react";
import { TranscriptionLine } from "@/components/TranscriptionLine";
import type { TranscriptionSegment } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TranscriptionDisplayProps {
  segments: TranscriptionSegment[];
  focusedQuestion?: string;
  onAnswerLine?: (text: string) => void;
  className?: string;
}

/**
 * Only the most recent MAX_RENDERED segments are rendered. Older history
 * stays in state (for prompts/export/persistence) but is dropped from the
 * DOM so multi-hour sessions don't accumulate thousands of live nodes.
 * The cap is generous — far more than a user scrolls back through.
 */
const MAX_RENDERED = 300;

const MemoizedTranscriptionLine = memo(TranscriptionLine);

export function TranscriptionDisplay({
  segments,
  focusedQuestion,
  onAnswerLine,
  className,
}: TranscriptionDisplayProps) {
  const rendered =
    segments.length > MAX_RENDERED ? segments.slice(-MAX_RENDERED) : segments;

  if (rendered.length === 0) {
    return null;
  }

  const normalizedFocus = focusedQuestion?.trim() ?? "";

  return (
    <div className={cn("w-full space-y-1.5", className)}>
      {rendered.map((segment) => (
        <MemoizedTranscriptionLine
          key={segment.id}
          segment={segment}
          isFinal={segment.isFinal}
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
