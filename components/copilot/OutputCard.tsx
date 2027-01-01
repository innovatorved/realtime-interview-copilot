"use client";

import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  Copy,
  CornerDownRight,
  FileDown,
  FileText,
} from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  compactTextSurface,
  overlayPanel,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import {
  useCopilotCompletion,
  useCopilotReadAloud,
} from "@/components/CopilotSessionProvider";
import {
  ReadAloudListenButton,
  ReadAloudSettingsPopover,
} from "@/components/copilot/ReadAloudControls";
import { TurnStepper } from "@/components/copilot/TurnStepper";
import SafeMarkdown from "@/components/SafeMarkdown";
import { AnswerRefinementBar } from "@/components/ui/AnswerRefinementBar";
import { ActionButton, Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/Kbd";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import { copyToClipboard, downloadTextFile } from "@/lib/browser-utils";
import { resolveOutputCardViewState } from "@/lib/output-view-state";
import type { RefinementPreset } from "@/lib/refinement-presets";

interface OutputCardProps {
  onSave: () => Promise<boolean> | boolean | void;
  focusedQuestion?: string;
  isSummary?: boolean;
  isLoading?: boolean;
  isRegenerating?: boolean;
  isInterrupted?: boolean;
  isIncompleteTurn?: boolean;
  turnsCount?: number;
  activeTurnIndex?: number;
  canGoPrevTurn?: boolean;
  canGoNextTurn?: boolean;
  onPrevTurn?: () => void;
  onNextTurn?: () => void;
  onTryMockInterview?: () => void;
  onRefine?: (preset: RefinementPreset) => void;
  onRegenerate?: () => void;
  canRegenerate?: boolean;
}

export const OutputCard = memo(function OutputCard({
  onSave,
  focusedQuestion,
  isSummary = false,
  isLoading = false,
  isRegenerating = false,
  isInterrupted = false,
  isIncompleteTurn = false,
  turnsCount = 0,
  activeTurnIndex = 0,
  canGoPrevTurn = false,
  canGoNextTurn = false,
  onPrevTurn,
  onNextTurn,
  onTryMockInterview,
  onRefine,
  onRegenerate,
  canRegenerate = false,
}: OutputCardProps) {
  const completion = useCopilotCompletion();
  const { isSupported: readAloudSupported } = useCopilotReadAloud();
  const announce = useLiveAnnouncement();
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const wasLoadingRef = useRef(isLoading);
  const { ref: scrollRef, handleScroll } = useStickToBottom(completion);
  const viewState = resolveOutputCardViewState({
    completion,
    isLoading,
    isSummary,
  });

  useEffect(() => {
    if (wasLoadingRef.current && !isLoading && completion.trim()) {
      announce(isSummary ? "Call summary ready" : "Answer ready");
    }
    wasLoadingRef.current = isLoading;
  }, [announce, completion, isLoading, isSummary]);

  const handleSaveClick = useCallback(async () => {
    if (!completion.trim()) return;
    const ok = await onSave();
    if (ok !== false) {
      setSaved(true);
      announce("Note saved");
      setTimeout(() => setSaved(false), 1800);
    }
  }, [announce, completion, onSave]);

  const handleCopy = useCallback(async () => {
    if (!completion.trim()) return;
    if (await copyToClipboard(completion)) {
      setCopied(true);
      announce("Output copied to clipboard");
      setTimeout(() => setCopied(false), 1800);
    }
  }, [announce, completion]);

  const handleDownload = useCallback(() => {
    if (!completion.trim()) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    downloadTextFile(completion, `copilot-output-${stamp}.md`);
  }, [completion]);

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col md:h-full md:overflow-hidden ${overlayPanel}`}
    >
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-default px-3 py-1.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          {isSummary ? (
            <h2 className="m-0 inline-flex shrink-0 items-center gap-1 rounded border border-info/30 bg-info/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-info">
              <FileText className="h-3 w-3" aria-hidden />
              Call summary
            </h2>
          ) : (
            <h2
              className={`m-0 shrink-0 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-text-tertiary ${overlayTextShadow}`}
            >
              Answer
            </h2>
          )}

          {turnsCount > 0 && onPrevTurn && onNextTurn && (
            <TurnStepper
              turnsCount={turnsCount}
              activeTurnIndex={activeTurnIndex}
              canGoPrev={canGoPrevTurn}
              canGoNext={canGoNextTurn}
              onPrev={onPrevTurn}
              onNext={onNextTurn}
              isIncomplete={isIncompleteTurn}
            />
          )}

          {isRegenerating ? (
            <span
              role="status"
              aria-live="polite"
              className="inline-flex shrink-0 items-center gap-1 rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] text-accent-text"
            >
              <span
                className="h-1.5 w-1.5 animate-recording-pulse rounded-full bg-accent"
                aria-hidden
              />
              Regenerating…
            </span>
          ) : (
            (isInterrupted || isIncompleteTurn) && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] text-warning">
                <AlertTriangle className="h-2.5 w-2.5" aria-hidden />
                Interrupted
              </span>
            )
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {readAloudSupported && (
            <>
              <ReadAloudListenButton text={completion} />
              <ReadAloudSettingsPopover align="right" />
              <span
                className="mx-0.5 h-4 w-px shrink-0 bg-border-subtle"
                aria-hidden
              />
            </>
          )}
          {completion.trim() && (
            <>
              <ActionButton
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 gap-1 px-2 text-[11px] text-text-secondary hover:text-text-primary"
                onClick={() => void handleCopy()}
                title={
                  copied
                    ? "Copied output as Markdown"
                    : "Copy output as Markdown"
                }
                icon={
                  copied ? (
                    <Check
                      className="h-3.5 w-3.5 shrink-0 text-accent-text"
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )
                }
                label={copied ? "Copied" : "Copy"}
                labelContext="output as Markdown"
                labelVisibility="sm"
              />
              <ActionButton
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 gap-1 px-2 text-[11px] text-text-secondary hover:text-text-primary"
                onClick={handleDownload}
                title="Export output as Markdown (.md)"
                icon={
                  <FileDown
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                }
                label="Export .md"
                labelContext="output as Markdown"
                labelVisibility="sm"
              />
            </>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!completion.trim()}
            className="h-7 shrink-0 gap-1.5 text-[11px]"
            onClick={() => void handleSaveClick()}
          >
            {saved ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-accent-text" />
            ) : (
              <BookmarkPlus className="h-3.5 w-3.5 shrink-0" />
            )}
            {saved ? "Saved" : "Save note"}
          </Button>
        </div>
      </div>

      {focusedQuestion?.trim() && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-surface-inset/50 px-4 py-1.5 text-[11px] text-text-secondary">
          <CornerDownRight
            className="h-3 w-3 shrink-0 text-accent-text"
            aria-hidden
          />
          <span className="min-w-0 truncate" title={focusedQuestion}>
            {focusedQuestion}
          </span>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        data-copilot-scroll
        aria-busy={isLoading ? "true" : undefined}
        className="custom-scrollbar scroll-fade-y min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5 sm:py-5"
      >
        {viewState.kind === "loading" ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col gap-3 px-1 py-1"
          >
            <div
              className={`inline-flex items-center gap-2 text-xs font-medium text-text-secondary ${overlayTextShadow}`}
            >
              <span className="relative flex h-2 w-2" aria-hidden>
                <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
              </span>
              {viewState.label}
            </div>
            <div className="space-y-2.5" aria-hidden>
              <div className="h-3 w-3/4 animate-skeleton rounded" />
              <div className="h-3 w-full animate-skeleton rounded" />
              <div className="h-3 w-5/6 animate-skeleton rounded" />
              <div className="h-3 w-2/3 animate-skeleton rounded" />
            </div>
          </div>
        ) : viewState.kind === "empty" ? (
          <div
            className={`flex h-full min-h-[80px] flex-col items-start justify-center px-1 ${overlayTextShadow}`}
          >
            <p className="text-sm font-medium text-text-secondary">
              Ready when you are
            </p>
            <p className="mt-1 inline-flex flex-wrap items-center gap-1.5 text-xs text-text-tertiary">
              Capture live audio, then press
              <Kbd keys="↵" size="sm" />
              or click any transcript line to answer — or turn on{" "}
              <span className="font-medium text-text-secondary">
                Auto-Answer
              </span>{" "}
              for hands-free replies.
            </p>
            {onTryMockInterview && (
              <p className="mt-2.5 text-xs text-text-tertiary">
                Want to test resume grounding without joining a call?{" "}
                <button
                  type="button"
                  onClick={onTryMockInterview}
                  className="font-medium text-accent-text underline underline-offset-4 transition-colors hover:text-accent cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                >
                  Try Mock Interview
                </button>
              </p>
            )}
          </div>
        ) : (
          <div
            className={`prose prose-invert prose-sm max-w-none text-sm leading-relaxed text-text-primary ${compactTextSurface} ${overlayTextShadow}`}
          >
            <SafeMarkdown>{completion}</SafeMarkdown>
          </div>
        )}
      </div>

      {viewState.kind === "content" && !isLoading && !isSummary && (
        <AnswerRefinementBar
          onRefine={onRefine}
          onRegenerate={onRegenerate}
          canRegenerate={canRegenerate}
          disabled={isLoading}
        />
      )}
    </div>
  );
});
