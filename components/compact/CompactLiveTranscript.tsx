"use client";

import { ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { memo, useMemo } from "react";
import {
  compactTextSurface,
  overlayTextBlock,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import { useOptionalTranscriptionData } from "@/components/TranscriptionContext";
import { TranscriptionLine } from "@/components/TranscriptionLine";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import {
  EMPTY_INTERIM_SEGMENTS,
  getActiveInterimSegments,
  type InterimSegmentsMap,
} from "@/lib/transcription/segmentMerger";
import type { TranscriptionSegment } from "@/lib/types";
import { cn } from "@/lib/utils";

const MAX_TICKER_RENDERED = 10;
const MAX_LIST_RENDERED = 300;
const EMPTY_SEGMENTS: TranscriptionSegment[] = [];

const MemoizedTranscriptionLine = memo(TranscriptionLine);

const FinalizedCompactList = memo(function FinalizedCompactList({
  segments,
  normalizedFocus,
  onAnswerLine,
  isAnswerBusy,
}: {
  segments: readonly TranscriptionSegment[];
  normalizedFocus: string;
  onAnswerLine?: (text: string) => void;
  isAnswerBusy: boolean;
}) {
  return (
    <>
      {segments.map((segment) => (
        <MemoizedTranscriptionLine
          key={segment.id}
          segment={segment}
          isFocused={
            normalizedFocus.length > 0 &&
            segment.text.trim() === normalizedFocus
          }
          onAnswerLine={isAnswerBusy ? undefined : onAnswerLine}
        />
      ))}
    </>
  );
});

interface CompactLiveTranscriptProps {
  /** Optional override for isolated unit tests without TranscriptionProvider. */
  segments?: TranscriptionSegment[];
  interimSegments?: InterimSegmentsMap;
  mode: "ticker" | "list";
  collapsed: boolean;
  onToggleCollapsed: () => void;
  focusedQuestion?: string;
  onAnswerLine?: (text: string) => void;
  isAnswerBusy?: boolean;
}

/** Live transcript strip for compact overlay — transparent shell, text halo. */
export const CompactLiveTranscript = memo(function CompactLiveTranscript({
  segments: segmentsProp,
  interimSegments: interimSegmentsProp,
  mode,
  collapsed,
  onToggleCollapsed,
  focusedQuestion,
  onAnswerLine,
  isAnswerBusy = false,
}: CompactLiveTranscriptProps) {
  const contextData = useOptionalTranscriptionData();
  const segments =
    segmentsProp ?? contextData?.finalizedSegments ?? EMPTY_SEGMENTS;
  const interimSegments =
    interimSegmentsProp ??
    (segmentsProp !== undefined
      ? EMPTY_INTERIM_SEGMENTS
      : (contextData?.interimSegments ?? EMPTY_INTERIM_SEGMENTS));

  const renderedInterimSegments = useMemo(
    () =>
      getActiveInterimSegments(interimSegments).filter(
        (segment) => segment.text.trim().length > 0,
      ),
    [interimSegments],
  );

  const maxFinalizedRendered =
    mode === "ticker"
      ? Math.max(0, MAX_TICKER_RENDERED - renderedInterimSegments.length)
      : MAX_LIST_RENDERED;

  const renderedFinalizedSegments = useMemo(() => {
    const visible = segments.filter(
      (segment) => segment.text.trim().length > 0,
    );
    if (maxFinalizedRendered === 0) return EMPTY_SEGMENTS;
    if (visible.length > maxFinalizedRendered) {
      return visible.slice(-maxFinalizedRendered);
    }
    return visible;
  }, [maxFinalizedRendered, segments]);

  const totalRenderedCount =
    renderedFinalizedSegments.length + renderedInterimSegments.length;
  const isTicker = mode === "ticker";
  const lastSegment =
    renderedInterimSegments[renderedInterimSegments.length - 1] ??
    renderedFinalizedSegments[renderedFinalizedSegments.length - 1];
  const scrollTrigger =
    !collapsed && lastSegment
      ? `${mode}:${totalRenderedCount}:${lastSegment.id}:${lastSegment.text}:${lastSegment.isFinal}`
      : "";

  const {
    ref: scrollRef,
    showLatest,
    handleScroll,
    scrollToLatest,
  } = useStickToBottom(scrollTrigger, isTicker ? 12 : 48, isTicker ? 16 : 60);

  if (totalRenderedCount === 0) return null;

  const normalizedFocus = focusedQuestion?.trim() ?? "";

  if (collapsed) {
    return (
      <div
        data-clickable
        className="shrink-0 border-t border-border-subtle/40 bg-transparent px-3 py-1"
      >
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-expanded={false}
          aria-label="Expand live transcript"
          title="Expand live transcript"
          className="flex h-4 w-full items-center justify-between gap-2 text-left text-text-tertiary transition-colors hover:text-text-primary cursor-pointer"
        >
          <span
            className={`font-mono text-[10px] font-semibold uppercase tracking-wider ${overlayTextShadow}`}
          >
            Live transcript
          </span>
          <ChevronDown className="h-3 w-3 shrink-0" aria-hidden />
        </button>
      </div>
    );
  }

  return (
    <section
      data-clickable
      aria-label="Live transcript"
      className={cn(
        "relative flex flex-col border-t border-border-subtle/40 bg-transparent px-3",
        isTicker ? "shrink-0 py-1" : "min-h-0 flex-1 py-1.5",
      )}
    >
      <div className="mb-0.5 flex h-4 shrink-0 items-center justify-between gap-2">
        <span
          className={`font-mono text-[10px] font-semibold uppercase tracking-wider text-text-tertiary ${overlayTextShadow}`}
        >
          Live transcript
        </span>
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-expanded={true}
          aria-label="Collapse live transcript"
          title="Collapse live transcript"
          className="inline-flex h-4 w-4 items-center justify-center rounded text-text-tertiary transition-colors hover:bg-surface-overlay/60 hover:text-text-primary cursor-pointer"
        >
          <ChevronUp className="h-3 w-3" aria-hidden />
        </button>
      </div>

      {isTicker ? (
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-label="Live transcript"
          className="custom-scrollbar max-h-[44px] space-y-0.5 overflow-y-auto"
        >
          {renderedFinalizedSegments.map((segment, index) => {
            const isNewest =
              renderedInterimSegments.length === 0 &&
              index === renderedFinalizedSegments.length - 1;
            const finalized = segment.isFinal !== false;
            const speakerIdx =
              typeof segment.speaker === "number" ? segment.speaker : null;
            const cleanText = segment.text.trim();
            const isFocused =
              normalizedFocus.length > 0 && cleanText === normalizedFocus;

            return (
              <div
                key={segment.id}
                aria-live={!finalized ? "off" : undefined}
                className={cn(
                  "group flex min-h-5 items-center justify-between gap-2 min-w-0 rounded px-1.5 py-0.5 transition-colors",
                  overlayTextShadow,
                  isNewest
                    ? compactTextSurface
                    : `${overlayTextBlock} bg-black/10`,
                  isFocused && "bg-accent-muted/35",
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {speakerIdx !== null && (
                    <span
                      className={cn(
                        "shrink-0 rounded px-1 py-px font-mono text-[9px] font-semibold tracking-wide",
                        speakerIdx % 2 === 0
                          ? "border border-emerald-500/25 bg-emerald-500/15 text-emerald-300"
                          : "border border-sky-500/25 bg-sky-500/15 text-sky-300",
                      )}
                    >
                      Speaker {speakerIdx + 1}
                    </span>
                  )}
                  <p
                    title={cleanText}
                    className={cn(
                      "compact-scaled-transcript-ticker min-w-0 flex-1 truncate",
                      !finalized
                        ? "italic text-text-secondary"
                        : isNewest
                          ? "text-text-primary"
                          : "text-text-secondary",
                    )}
                  >
                    {cleanText}
                  </p>
                </div>

                {onAnswerLine && cleanText.length > 0 && (
                  <button
                    type="button"
                    disabled={isAnswerBusy}
                    onClick={() => onAnswerLine(cleanText)}
                    title="Answer this turn"
                    aria-label={`Answer this turn: ${cleanText.slice(0, 60)}`}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 rounded border border-accent/30 bg-accent-muted px-1.5 py-px text-[10px] font-medium text-accent-text transition-opacity hover:bg-accent/20 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer",
                      isNewest
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
                    )}
                  >
                    <Sparkles className="h-2.5 w-2.5" aria-hidden />
                    <span>Answer this</span>
                  </button>
                )}
              </div>
            );
          })}
          {renderedInterimSegments.map((segment, index) => {
            const isNewest = index === renderedInterimSegments.length - 1;
            const speakerIdx =
              typeof segment.speaker === "number" ? segment.speaker : null;
            const cleanText = segment.text.trim();
            const isFocused =
              normalizedFocus.length > 0 && cleanText === normalizedFocus;

            return (
              <div
                key={segment.id}
                aria-live="off"
                className={cn(
                  "group flex h-5 items-center justify-between gap-2 min-w-0 rounded px-1.5 transition-colors",
                  overlayTextShadow,
                  isNewest
                    ? `${compactTextSurface} py-0`
                    : `${overlayTextBlock} bg-black/10`,
                  isFocused && "bg-accent-muted/35",
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {speakerIdx !== null && (
                    <span
                      className={cn(
                        "shrink-0 rounded px-1 py-px font-mono text-[9px] font-semibold tracking-wide",
                        speakerIdx % 2 === 0
                          ? "border border-emerald-500/25 bg-emerald-500/15 text-emerald-300"
                          : "border border-sky-500/25 bg-sky-500/15 text-sky-300",
                      )}
                    >
                      Speaker {speakerIdx + 1}
                    </span>
                  )}
                  <p
                    title={cleanText}
                    className="min-w-0 flex-1 truncate text-[11px] leading-4 italic text-text-secondary"
                  >
                    {cleanText}
                  </p>
                </div>

                {onAnswerLine && cleanText.length > 0 && (
                  <button
                    type="button"
                    disabled={isAnswerBusy}
                    onClick={() => onAnswerLine(cleanText)}
                    title="Answer this turn"
                    aria-label={`Answer this turn: ${cleanText.slice(0, 60)}`}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 rounded border border-accent/30 bg-accent-muted px-1.5 py-px text-[10px] font-medium text-accent-text transition-opacity hover:bg-accent/20 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer",
                      isNewest
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
                    )}
                  >
                    <Sparkles className="h-2.5 w-2.5" aria-hidden />
                    <span>Answer this</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-label="Live transcript"
          className="compact-scaled-transcript-list custom-scrollbar min-h-0 flex-1 space-y-1 overflow-y-auto pt-0.5"
        >
          <FinalizedCompactList
            segments={renderedFinalizedSegments}
            normalizedFocus={normalizedFocus}
            onAnswerLine={onAnswerLine}
            isAnswerBusy={isAnswerBusy}
          />
          {renderedInterimSegments.map((segment) => (
            <MemoizedTranscriptionLine
              key={segment.id}
              segment={segment}
              isFocused={
                normalizedFocus.length > 0 &&
                segment.text.trim() === normalizedFocus
              }
              onAnswerLine={isAnswerBusy ? undefined : onAnswerLine}
            />
          ))}
        </div>
      )}

      {showLatest && (
        <button
          type="button"
          data-clickable
          onClick={scrollToLatest}
          className="absolute bottom-1 left-1/2 z-10 -translate-x-1/2 animate-fade-in-scale cursor-pointer rounded-full border border-border-subtle bg-surface-raised/95 px-2.5 py-0.5 text-[10px] font-medium text-text-secondary shadow-sm backdrop-blur-md transition-colors hover:border-accent/50 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Latest ↓
        </button>
      )}
    </section>
  );
});
