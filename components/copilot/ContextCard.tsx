"use client";

/** Context toolbar on the full Copilot surface. */

import {
  ArrowRight,
  ChevronDown,
  Loader2,
  RotateCcw,
  Square,
} from "lucide-react";
import dynamic from "next/dynamic";
import { memo, type RefObject, useState } from "react";
import { AutoAnswerToggle } from "@/components/copilot/AutoAnswerToggle";
import { InterviewContextEditor } from "@/components/InterviewContextEditor";
import { useInterviewContext } from "@/components/InterviewContextProvider";
import { Button } from "@/components/ui/button";
import { hasAttachedContext } from "@/lib/prompt-context";
import { FLAGS } from "@/lib/types";
import { cn } from "@/lib/utils";

const RecorderTranscriber = dynamic(() => import("@/components/recorder"), {
  ssr: false,
  loading: () => (
    <div className="h-8 w-28 shrink-0 animate-skeleton rounded-md" />
  ),
});

interface ContextCardProps {
  formRef: RefObject<HTMLFormElement | null>;
  activeFlag: FLAGS | null;
  isLoadingGenerate: boolean;
  autoAnswer: boolean;
  autoAnswerStatus: "off" | "listening" | "speaking" | "thinking";
  onToggleAutoAnswer: () => void;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
  onStop: (e?: React.MouseEvent<HTMLButtonElement>) => void;
  onNewSession?: () => void;
  hasSessionData?: boolean;
  hasTranscript?: boolean;
}

export const ContextCard = memo(function ContextCard({
  formRef,
  activeFlag,
  isLoadingGenerate,
  autoAnswer,
  autoAnswerStatus,
  onToggleAutoAnswer,
  onSubmit,
  onStop,
  onNewSession,
  hasSessionData = false,
  hasTranscript = false,
}: ContextCardProps) {
  const { resumeText, jobDescription, isSaving } = useInterviewContext();
  const [detailsOpen, setDetailsOpen] = useState(false);

  const attached = hasAttachedContext({ resumeText, jobDescription });
  const isSummarizing = isLoadingGenerate && activeFlag === FLAGS.SUMMARIZER;
  const isCopilotGenerating = isLoadingGenerate && !isSummarizing;

  return (
    <div className="app-toolbar shrink-0 overflow-hidden rounded-lg border border-border-default">
      <form ref={formRef} onSubmit={onSubmit} className="flex flex-col">
        <div className="flex items-center gap-2 overflow-x-auto px-3 py-2 custom-scrollbar">
          {/* Primary live + auto-answer controls */}
          <div className="flex shrink-0 items-center gap-1.5">
            <RecorderTranscriber />

            <AutoAnswerToggle
              enabled={autoAnswer}
              status={autoAnswerStatus}
              onToggle={onToggleAutoAnswer}
            />
          </div>

          <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden />

          {/* Secondary context & session controls */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setDetailsOpen((open) => !open)}
              title={
                attached
                  ? "Resume / JD attached — click to edit context"
                  : "Add interview notes, resume, or job description"
              }
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap",
                detailsOpen
                  ? "border-accent/30 bg-accent-muted text-accent-text"
                  : "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
              )}
              aria-expanded={detailsOpen}
            >
              {attached && (
                <span
                  aria-hidden
                  className="h-1.5 w-1.5 rounded-full bg-info"
                />
              )}
              <span>Context</span>
              <ChevronDown
                className={cn(
                  "h-3 w-3 transition-transform",
                  detailsOpen && "rotate-180",
                )}
              />
            </button>
            {isSaving && (
              <span className="inline-flex items-center gap-1 font-mono text-[10px] text-text-tertiary">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span className="hidden md:inline">Saving</span>
              </span>
            )}
          </div>

          {/* Primary answer + session reset */}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {onNewSession && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onNewSession}
                disabled={!hasSessionData && !isLoadingGenerate}
                title="Start a new session (clears transcript, outputs, history & Ask AI chat)"
                aria-label="Start a new session"
                className="h-8 gap-1.5 px-2.5 text-xs text-text-secondary hover:bg-destructive-muted hover:text-destructive disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">New</span>
              </Button>
            )}
            <button
              type={isCopilotGenerating ? "button" : "submit"}
              disabled={isSummarizing}
              onClick={isCopilotGenerating ? onStop : undefined}
              title={
                isCopilotGenerating
                  ? "Stop generating"
                  : hasTranscript
                    ? "Answer the latest question (Enter)"
                    : "Answer the latest question (Enter) — start listening first"
              }
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-3 text-xs font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45 cursor-pointer",
                isCopilotGenerating
                  ? "border-destructive/30 bg-destructive-muted text-destructive hover:bg-destructive/20"
                  : "border-accent/30 bg-accent-muted text-accent-text hover:bg-accent/20",
              )}
            >
              {isCopilotGenerating ? (
                <>
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>Stop</span>
                </>
              ) : (
                <>
                  <span>Answer</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </>
              )}
            </button>
          </div>
        </div>

        {detailsOpen && <InterviewContextEditor variant="default" />}
      </form>
    </div>
  );
});
