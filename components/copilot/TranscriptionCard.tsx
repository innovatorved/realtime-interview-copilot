"use client";

import { Check, Copy, FileDown, FileText, Mic, Square } from "lucide-react";
import { memo, type RefObject, useMemo, useState } from "react";
import {
  overlayPanel,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import { TranscriptionDisplay } from "@/components/TranscriptionDisplay";
import { ActionButton } from "@/components/ui/button";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { useActiveShortcuts } from "@/hooks/useActiveShortcuts";
import { copyToClipboard } from "@/lib/browser-utils";
import {
  combineSegments,
  EMPTY_INTERIM_SEGMENTS,
  getActiveInterimSegments,
  type InterimSegmentsMap,
} from "@/lib/transcription/segmentMerger";
import { filterInterviewerSegments } from "@/lib/transcription/speakerRoles";
import {
  downloadTranscriptMarkdown,
  formatTranscriptMarkdown,
} from "@/lib/transcription/transcript-persistence";
import type { TranscriptionSegment } from "@/lib/types";
import { cn } from "@/lib/utils";

type TranscriptSpeakerFilter = "all" | "interviewer";

interface TranscriptionCardProps {
  transcriptionBoxRef: RefObject<HTMLDivElement | null>;
  segments: TranscriptionSegment[];
  interimSegments?: InterimSegmentsMap;
  isRecording?: boolean;
  onClear: () => void;
  onScroll?: () => void;
  showLatest?: boolean;
  onJumpToLatest?: () => void;
  /** True when the transcript was restored from local storage on launch. */
  hasRestoredTranscript?: boolean;
  focusedQuestion?: string;
  onAnswerLine?: (text: string) => void;
  onSummarize?: () => void;
  isSummarizing?: boolean;
  summarizeDisabled?: boolean;
  onTryMockInterview?: () => void;
}

export const TranscriptionCard = memo(function TranscriptionCard({
  transcriptionBoxRef,
  segments,
  interimSegments = EMPTY_INTERIM_SEGMENTS,
  isRecording = false,
  onClear,
  onScroll,
  showLatest = false,
  onJumpToLatest,
  hasRestoredTranscript = false,
  focusedQuestion,
  onAnswerLine,
  onSummarize,
  isSummarizing = false,
  summarizeDisabled = false,
  onTryMockInterview,
}: TranscriptionCardProps) {
  const announce = useLiveAnnouncement();
  const { getFormatted } = useActiveShortcuts();
  const summaryShortcut = getFormatted("generate-summary");
  const [copied, setCopied] = useState(false);
  const [speakerFilter, setSpeakerFilter] =
    useState<TranscriptSpeakerFilter>("all");

  const visibleFinalizedSegments = useMemo(
    () =>
      speakerFilter === "interviewer"
        ? filterInterviewerSegments(segments)
        : segments,
    [segments, speakerFilter],
  );

  const visibleInterimSegments = useMemo(() => {
    const active = getActiveInterimSegments(interimSegments);
    return speakerFilter === "interviewer"
      ? filterInterviewerSegments(active)
      : active;
  }, [interimSegments, speakerFilter]);

  const hasAnySegments =
    segments.length > 0 ||
    interimSegments.system !== null ||
    interimSegments.mic !== null;
  const hasVisibleSegments =
    visibleFinalizedSegments.length > 0 || visibleInterimSegments.length > 0;

  const handleCopy = async () => {
    if (!hasAnySegments) return;
    const allSegments = combineSegments(segments, interimSegments);
    if (await copyToClipboard(formatTranscriptMarkdown(allSegments))) {
      setCopied(true);
      announce("Transcript copied to clipboard");
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col md:h-full md:overflow-hidden ${overlayPanel}`}
    >
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-default px-3 py-1.5 md:h-10 md:flex-nowrap md:overflow-x-auto md:py-0 custom-scrollbar">
        <div className="flex shrink-0 items-center gap-2.5">
          <h2
            className={`m-0 flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-text-tertiary whitespace-nowrap ${overlayTextShadow}`}
          >
            <StatusIndicator
              variant={isRecording ? "recording" : "off"}
              size="xs"
              pulse={isRecording ? "recording" : "none"}
              label={isRecording ? "Recording active" : "Recording idle"}
            />
            Live transcript
          </h2>
          <div
            role="group"
            aria-label="Filter transcript by speaker"
            className="inline-flex shrink-0 items-center rounded-md border border-border-default bg-surface-inset p-0.5"
          >
            <button
              type="button"
              aria-pressed={speakerFilter === "all"}
              onClick={() => setSpeakerFilter("all")}
              className={cn(
                "inline-flex min-h-6 min-w-6 items-center justify-center rounded px-2 py-0.5 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer whitespace-nowrap",
                speakerFilter === "all"
                  ? "bg-surface-overlay text-text-primary"
                  : "text-text-tertiary hover:text-text-secondary",
              )}
            >
              All
            </button>
            <button
              type="button"
              aria-pressed={speakerFilter === "interviewer"}
              onClick={() => setSpeakerFilter("interviewer")}
              className={cn(
                "inline-flex min-h-6 min-w-6 items-center justify-center rounded px-2 py-0.5 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer whitespace-nowrap",
                speakerFilter === "interviewer"
                  ? "bg-surface-overlay text-text-primary"
                  : "text-text-tertiary hover:text-text-secondary",
              )}
            >
              Interviewer only
            </button>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onSummarize && (
            <>
              <button
                type="button"
                onClick={onSummarize}
                disabled={
                  (!isSummarizing && !hasAnySegments) || summarizeDisabled
                }
                title={
                  isSummarizing
                    ? `Stop summarizing (${summaryShortcut})`
                    : hasAnySegments
                      ? `Summarize this entire transcript into structured notes (${summaryShortcut})`
                      : "Capture live audio first to summarize"
                }
                aria-label={
                  isSummarizing ? "Stop summarizing" : "Summarize transcript"
                }
                className={cn(
                  "inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 cursor-pointer",
                  isSummarizing
                    ? "border border-info/30 bg-info/15 text-info hover:bg-info/20"
                    : "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
                )}
              >
                {isSummarizing ? (
                  <Square className="h-2.5 w-2.5" />
                ) : (
                  <FileText className="h-3 w-3" />
                )}
                <span>{isSummarizing ? "Stop" : "Summarize"}</span>
              </button>
              <span
                className="mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle"
                aria-hidden
              />
            </>
          )}
          <button
            type="button"
            className="rounded px-2 py-1 text-[11px] font-medium text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-secondary disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
            onClick={() => void handleCopy()}
            disabled={!hasAnySegments}
            title="Copy transcript as Markdown"
          >
            {copied ? (
              <span className="inline-flex items-center gap-1 text-accent-text">
                <Check className="h-3 w-3" /> Copied
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <Copy className="h-3 w-3" /> Copy
              </span>
            )}
          </button>
          <ActionButton
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 gap-1 px-2 text-[11px] text-text-secondary hover:text-text-primary"
            onClick={() =>
              downloadTranscriptMarkdown(
                combineSegments(segments, interimSegments),
              )
            }
            disabled={!hasAnySegments}
            title="Export transcript as Markdown (.md)"
            icon={
              <FileDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            }
            label="Export .md"
            labelContext="transcript as Markdown"
            labelVisibility="sm"
          />
          <button
            type="button"
            className="rounded px-2 py-1 text-[11px] font-medium text-text-tertiary transition-colors hover:bg-destructive-muted hover:text-destructive disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
            onClick={onClear}
            disabled={!hasAnySegments}
          >
            Clear
          </button>
        </div>
      </div>
      {hasRestoredTranscript && hasAnySegments && (
        <div className="mx-3 mt-2 flex shrink-0 items-center justify-between rounded-md border border-border-subtle/40 bg-surface-inset px-2.5 py-1">
          <span className="text-[10px] text-text-tertiary">
            Restored your previous transcript. Clear to start fresh.
          </span>
          <button
            type="button"
            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-text-secondary underline underline-offset-2 hover:text-text-primary cursor-pointer"
            onClick={onClear}
          >
            Discard
          </button>
        </div>
      )}
      <div className="relative min-h-0 flex-1 p-3">
        <div
          ref={transcriptionBoxRef}
          onScroll={onScroll}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-label="Live transcript"
          className="custom-scrollbar scroll-fade-y scroll-pb-[var(--scroll-offset-overlay-bottom)] -mr-1 h-full min-h-0 overflow-y-auto pb-14 pr-1"
        >
          {!hasAnySegments ? (
            <div
              className={`flex h-full min-h-[80px] flex-col items-start justify-center px-2 ${overlayTextShadow}`}
            >
              <p className="inline-flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                <Mic className="h-3.5 w-3.5 text-text-tertiary" aria-hidden />
                {isRecording ? "Listening for speech…" : "No transcript yet"}
              </p>
              <p className="mt-1 text-xs text-text-tertiary">
                {isRecording
                  ? "Audio from your meeting will appear here live."
                  : "Click Start Listening above to capture live audio."}
              </p>
              {!isRecording && onTryMockInterview && (
                <button
                  type="button"
                  onClick={onTryMockInterview}
                  className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-accent-text underline underline-offset-4 transition-colors hover:text-accent cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                >
                  Or rehearse first in Mock Interview →
                </button>
              )}
            </div>
          ) : !hasVisibleSegments ? (
            <div
              className={`flex h-full min-h-[80px] flex-col items-start justify-center px-2 ${overlayTextShadow}`}
            >
              <p className="text-sm font-medium text-text-secondary">
                No interviewer lines yet
              </p>
              <p className="mt-1 text-xs text-text-tertiary">
                Your microphone lines are hidden by the Interviewer only filter.{" "}
                <button
                  type="button"
                  onClick={() => setSpeakerFilter("all")}
                  className="text-accent-text underline underline-offset-2 hover:text-accent cursor-pointer"
                >
                  Show all
                </button>
              </p>
            </div>
          ) : (
            <TranscriptionDisplay
              segments={visibleFinalizedSegments}
              interimSegments={visibleInterimSegments}
              focusedQuestion={focusedQuestion}
              onAnswerLine={onAnswerLine}
              liveRegion={false}
            />
          )}
        </div>
        {showLatest && onJumpToLatest && (
          <button
            type="button"
            onClick={onJumpToLatest}
            className="absolute bottom-2 left-1/2 -translate-x-1/2 animate-fade-in-scale rounded-full border border-border-subtle bg-surface-raised px-3 py-1 text-[10px] font-medium text-text-secondary shadow-sm transition-colors hover:text-text-primary"
          >
            Latest ↓
          </button>
        )}
      </div>
    </div>
  );
});
