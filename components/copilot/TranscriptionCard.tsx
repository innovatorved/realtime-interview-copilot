"use client";

import { Check, Copy, FileDown, Mic } from "lucide-react";
import { type RefObject, useState } from "react";
import {
  overlayPanel,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import { TranscriptionDisplay } from "@/components/TranscriptionDisplay";
import { copyToClipboard } from "@/lib/browser-utils";
import {
  downloadTranscriptMarkdown,
  formatTranscriptMarkdown,
} from "@/lib/transcription/transcript-persistence";
import type { TranscriptionSegment } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TranscriptionCardProps {
  transcriptionBoxRef: RefObject<HTMLDivElement | null>;
  segments: TranscriptionSegment[];
  isRecording?: boolean;
  onClear: () => void;
  onScroll?: () => void;
  showLatest?: boolean;
  onJumpToLatest?: () => void;
  /** True when the transcript was restored from local storage on launch. */
  hasRestoredTranscript?: boolean;
  focusedQuestion?: string;
  onAnswerLine?: (text: string) => void;
}

export function TranscriptionCard({
  transcriptionBoxRef,
  segments,
  isRecording = false,
  onClear,
  onScroll,
  showLatest = false,
  onJumpToLatest,
  hasRestoredTranscript = false,
  focusedQuestion,
  onAnswerLine,
}: TranscriptionCardProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (segments.length === 0) return;
    if (await copyToClipboard(formatTranscriptMarkdown(segments))) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div className={`flex h-full min-h-0 flex-col overflow-hidden ${overlayPanel}`}>
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border-default px-4">
        <span
          className={`flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-text-tertiary ${overlayTextShadow}`}
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              isRecording
                ? "animate-recording-pulse bg-signal-copilot"
                : "bg-text-tertiary/40",
            )}
          />
          Live transcript
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            className="rounded px-2 py-1 text-[11px] font-medium text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-secondary disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
            onClick={() => void handleCopy()}
            disabled={segments.length === 0}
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
          <button
            type="button"
            className="rounded px-2 py-1 text-[11px] font-medium text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-secondary disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
            onClick={() => downloadTranscriptMarkdown(segments)}
            disabled={segments.length === 0}
            title="Download transcript (.md)"
          >
            <span className="inline-flex items-center gap-1">
              <FileDown className="h-3 w-3" /> .md
            </span>
          </button>
          <button
            type="button"
            className="rounded px-2 py-1 text-[11px] font-medium text-text-tertiary transition-colors hover:bg-destructive-muted hover:text-destructive disabled:pointer-events-none disabled:opacity-40 cursor-pointer"
            onClick={onClear}
            disabled={segments.length === 0}
          >
            Clear
          </button>
        </div>
      </div>
      {hasRestoredTranscript && segments.length > 0 && (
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
          className="custom-scrollbar scroll-fade-y -mr-1 h-full min-h-0 overflow-y-auto pr-1"
        >
          {segments.length === 0 ? (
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
            </div>
          ) : (
            <TranscriptionDisplay
              segments={segments}
              focusedQuestion={focusedQuestion}
              onAnswerLine={onAnswerLine}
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
}
