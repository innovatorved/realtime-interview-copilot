"use client";

/** Context toolbar on the full Copilot surface. */

import {
  ArrowRight,
  ChevronDown,
  FileText,
  Loader2,
  RotateCcw,
  Square,
  Upload,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import {
  type ChangeEvent,
  memo,
  type RefObject,
  useRef,
  useState,
} from "react";
import { AutoAnswerToggle } from "@/components/copilot/AutoAnswerToggle";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { hasAttachedContext } from "@/lib/prompt-context";
import { parseResumeFile, RESUME_MAX_CHARS } from "@/lib/resume-parser";
import { FLAGS } from "@/lib/types";
import { cn } from "@/lib/utils";

const RecorderTranscriber = dynamic(() => import("@/components/recorder"), {
  ssr: false,
  loading: () => (
    <div className="h-8 w-28 shrink-0 animate-skeleton rounded-md" />
  ),
});

interface ContextCardProps {
  interviewNotes: string;
  onInterviewNotesChange: (value: string) => void;
  resumeText: string | null;
  resumeFileName: string | null;
  jobDescription: string;
  onJobDescriptionChange: (value: string) => void;
  onResumeParsed: (text: string, fileName: string) => void;
  onClearResume: () => void;
  isSaving?: boolean;
  isLoading?: boolean;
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
  interviewNotes,
  onInterviewNotesChange,
  resumeText,
  resumeFileName,
  jobDescription,
  onJobDescriptionChange,
  onResumeParsed,
  onClearResume,
  isSaving = false,
  isLoading = false,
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
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parseNotice, setParseNotice] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const attached = hasAttachedContext({ resumeText, jobDescription });
  const isSummarizing = isLoadingGenerate && activeFlag === FLAGS.SUMMARIZER;
  const isCopilotGenerating = isLoadingGenerate && !isSummarizing;

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setParseError(null);
    setParseNotice(null);
    setIsParsing(true);
    try {
      const { text, fileName, truncated } = await parseResumeFile(file);
      onResumeParsed(text, fileName);
      if (truncated) {
        setParseNotice(
          `Resume trimmed to the first ${RESUME_MAX_CHARS.toLocaleString()} characters to keep prompts fast.`,
        );
      }
    } catch (err: unknown) {
      setParseError(
        err instanceof Error ? err.message : "Failed to parse file",
      );
    } finally {
      setIsParsing(false);
    }
  };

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

          {/* Secondary context & session controls */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden />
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
              {attached ? (
                <span
                  aria-hidden
                  className="h-1.5 w-1.5 rounded-full bg-info"
                />
              ) : (
                <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />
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

            <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden />

            {/* Primary answer + session reset */}
            <div className="flex shrink-0 items-center gap-1.5">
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
        </div>

        {detailsOpen && (
          <div className="space-y-2 border-t border-border-default px-3 py-2">
            <div>
              <Label
                htmlFor="interview_notes"
                className="mb-1 block font-mono text-[10px] uppercase tracking-[0.04em] text-text-secondary"
              >
                Interview notes
              </Label>
              <Textarea
                id="interview_notes"
                placeholder="Role focus, talking points, or interview topic..."
                className="min-h-[64px] max-h-[96px] resize-none border-border-default bg-surface-elevated/80 text-xs backdrop-blur-[2px]"
                value={interviewNotes}
                onChange={(e) => onInterviewNotesChange(e.target.value)}
                disabled={isLoading}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.txt,.docx,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                className="hidden"
                onChange={(e) => void handleFileChange(e)}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-7 gap-1.5 text-[10px]"
                disabled={isParsing || isLoading}
                onClick={() => fileInputRef.current?.click()}
              >
                {isParsing ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Upload className="h-3 w-3" />
                )}
                Upload resume
              </Button>
              {resumeFileName && (
                <span className="inline-flex max-w-[160px] items-center gap-1 text-[10px] text-text-secondary">
                  <FileText className="h-3 w-3 shrink-0" />
                  <span className="truncate" title={resumeFileName}>
                    {resumeFileName}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 text-text-tertiary hover:text-text-primary"
                    aria-label="Clear resume"
                    onClick={() => {
                      setParseNotice(null);
                      onClearResume();
                    }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
            </div>
            {parseError && (
              <p className="text-[10px] text-destructive">{parseError}</p>
            )}
            {parseNotice && !parseError && (
              <p className="text-[10px] text-warning">{parseNotice}</p>
            )}
            <div>
              <Label
                htmlFor="job_description"
                className="mb-1 block font-mono text-[10px] uppercase tracking-[0.04em] text-text-secondary"
              >
                Job description
              </Label>
              <Textarea
                id="job_description"
                placeholder="Paste the job description..."
                className="min-h-[56px] max-h-[80px] resize-none border-border-default bg-surface-elevated/80 text-xs backdrop-blur-[2px]"
                value={jobDescription}
                onChange={(e) => onJobDescriptionChange(e.target.value)}
                disabled={isLoading}
              />
            </div>
          </div>
        )}
      </form>
    </div>
  );
});
