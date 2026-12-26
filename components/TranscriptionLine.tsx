"use client";

import { Sparkles } from "lucide-react";
import {
  overlayTextBlock,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import {
  getSegmentSpeakerLabel,
  resolveSegmentSpeakerRole,
} from "@/lib/transcription/speakerRoles";
import type { TranscriptionSegment } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TranscriptionLineProps {
  segment: TranscriptionSegment;
  isFocused?: boolean;
  onAnswerLine?: (text: string) => void;
  className?: string;
}

const formatTime = (seconds: number): string => {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
};

export function TranscriptionLine({
  segment,
  isFocused = false,
  onAnswerLine,
  className,
}: TranscriptionLineProps) {
  const finalized = segment.isFinal !== false;
  const speakerRole = resolveSegmentSpeakerRole(segment);
  const speakerLabel = getSegmentSpeakerLabel(segment);
  const speakerIdx =
    typeof segment.speaker === "number" ? segment.speaker : null;
  const isCandidate = speakerRole === "candidate";
  const cleanText = segment.text.trim();

  const badgeToneClass =
    speakerRole === "interviewer"
      ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
      : speakerRole === "candidate"
        ? "border-sky-500/25 bg-sky-500/10 text-sky-300"
        : speakerIdx !== null && speakerIdx % 2 === 0
          ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
          : "border-sky-500/25 bg-sky-500/10 text-sky-300";

  return (
    <div
      data-speaker-role={speakerRole ?? undefined}
      aria-live={!finalized ? "off" : undefined}
      className={cn(
        "group flex items-start justify-between gap-2.5 rounded-lg px-2.5 py-2 text-sm leading-relaxed break-words transition-colors hover:bg-surface-overlay/45",
        overlayTextBlock,
        overlayTextShadow,
        isFocused && "border border-border-default bg-surface-overlay/65",
        finalized
          ? isCandidate
            ? "text-text-secondary"
            : "text-text-primary"
          : "text-text-secondary opacity-85",
        className,
      )}
    >
      <span
        className={cn(
          "mt-0.5 shrink-0 font-mono text-[11px] tabular-nums",
          isFocused ? "text-accent-text" : "text-text-tertiary",
        )}
      >
        {formatTime(segment.startTime)}
      </span>

      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center justify-between gap-2">
          {speakerLabel ? (
            <span
              className={cn(
                "inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none",
                badgeToneClass,
              )}
            >
              {speakerLabel}
            </span>
          ) : (
            <span />
          )}

          {onAnswerLine && cleanText.length > 0 && (
            <button
              type="button"
              onClick={() => onAnswerLine(cleanText)}
              title="Answer this line"
              aria-label={`Answer this line: ${cleanText.slice(0, 60)}`}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded border border-accent/30 bg-accent-muted px-1.5 py-0.5 text-[10px] font-medium text-accent-text transition-opacity hover:bg-accent/20 cursor-pointer",
                isFocused
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
              )}
            >
              <Sparkles className="h-2.5 w-2.5" aria-hidden />
              Answer this
            </button>
          )}
        </div>

        <p
          className={cn(
            "text-xs leading-relaxed",
            isFocused && "font-medium",
            !finalized && "italic",
          )}
        >
          {segment.text}
        </p>
      </div>
    </div>
  );
}
