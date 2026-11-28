"use client";

import { Sparkles } from "lucide-react";
import {
  overlayTextBlock,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import type { TranscriptionSegment } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TranscriptionLineProps {
  segment: TranscriptionSegment;
  isFinal?: boolean;
  isFocused?: boolean;
  onAnswerLine?: (text: string) => void;
  className?: string;
}

const formatTime = (seconds: number): string => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 100);
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}.${ms.toString().padStart(2, "0")}`;
};

export function TranscriptionLine({
  segment,
  isFinal = false,
  isFocused = false,
  onAnswerLine,
  className,
}: TranscriptionLineProps) {
  const finalized = isFinal || segment.isFinal !== false;
  const speakerIdx =
    typeof segment.speaker === "number" ? segment.speaker : null;
  const cleanText = segment.text.trim();

  return (
    <div
      className={cn(
        "group flex items-start justify-between gap-2 rounded-md px-2 py-1 text-sm leading-tight break-words transition-colors hover:bg-surface-overlay/45",
        overlayTextBlock,
        overlayTextShadow,
        isFocused && "bg-accent-muted/35",
        finalized ? "text-text-primary" : "text-text-secondary opacity-90",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <span className="mr-2 font-mono text-[10px] tracking-wider text-text-tertiary">
          {formatTime(segment.startTime)} → {formatTime(segment.endTime)}
        </span>
        {speakerIdx !== null && (
          <span
            className={cn(
              "mr-1.5 inline-flex items-center rounded px-1 py-0.2 font-mono text-[9px] font-semibold uppercase tracking-wide",
              speakerIdx % 2 === 0
                ? "border border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
                : "border border-sky-500/25 bg-sky-500/10 text-sky-300",
            )}
          >
            Speaker {speakerIdx + 1}
          </span>
        )}
        <span className={cn("text-xs", !finalized && "italic")}>
          {segment.text}
        </span>
      </div>

      {onAnswerLine && cleanText.length > 0 && (
        <button
          type="button"
          onClick={() => onAnswerLine(cleanText)}
          title="Answer this line"
          aria-label={`Answer this line: ${cleanText.slice(0, 60)}`}
          className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded border border-accent/30 bg-accent-muted px-1.5 py-0.5 text-[10px] font-medium text-accent-text opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:bg-accent/20 cursor-pointer"
        >
          <Sparkles className="h-2.5 w-2.5" aria-hidden />
          Answer this
        </button>
      )}
    </div>
  );
}
