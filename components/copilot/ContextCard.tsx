"use client";

/** Context toolbar on the full Copilot surface. */

import {
  ChevronDown,
  FileText,
  Loader2,
  RotateCcw,
  Square,
  Upload,
  X,
  Zap,
} from "lucide-react";
import dynamic from "next/dynamic";
import {
  type ChangeEvent,
  memo,
  type RefObject,
  useRef,
  useState,
} from "react";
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
  flag: FLAGS;
  isLoadingGenerate: boolean;
  onFlagChange: (checked: boolean) => void;
  autoAnswer: boolean;
  autoAnswerStatus: "off" | "listening" | "speaking" | "thinking";
  onToggleAutoAnswer: () => void;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
  onStop: (e?: React.MouseEvent<HTMLButtonElement>) => void;
  onNewSession?: () => void;
  hasSessionData?: boolean;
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
  flag,
  isLoadingGenerate,
  onFlagChange,
  autoAnswer,
  autoAnswerStatus,
  onToggleAutoAnswer,
  onSubmit,
  onStop,
  onNewSession,
  hasSessionData = false,
}: ContextCardProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parseNotice, setParseNotice] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const attached = hasAttachedContext({ resumeText, jobDescription });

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
          {/* Primary live + mode controls */}
          <div className="flex shrink-0 items-center gap-1.5">
            <RecorderTranscriber />

            <fieldset
              aria-label="Response mode"
              className="m-0 inline-flex items-center rounded-md border border-border-default bg-surface-inset p-0.5"
            >
              <button
                type="button"
                aria-pressed={flag === FLAGS.COPILOT}
                onClick={() => onFlagChange(true)}
                title="Copilot mode (C)"
                className={cn(
                  "rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                  flag === FLAGS.COPILOT
                    ? "bg-accent-muted text-accent-text"
                    : "text-text-tertiary hover:text-text-secondary",
                )}
              >
                Copilot
              </button>
              <button
                type="button"
                aria-pressed={flag === FLAGS.SUMMARIZER}
                onClick={() => onFlagChange(false)}
                title="Summarize mode (S)"
                className={cn(
                  "rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                  flag === FLAGS.SUMMARIZER
                    ? "bg-info/15 text-info"
                    : "text-text-tertiary hover:text-text-secondary",
                )}
              >
                Summarize
              </button>
            </fieldset>

            <button
              type="button"
              aria-pressed={autoAnswer}
              onClick={onToggleAutoAnswer}
              title={
                autoAnswer
                  ? "Hands-free Auto-Answer ON — answers automatically when a question finishes"
                  : "Enable hands-free Auto-Answer (VAD)"
              }
              className={cn(
                "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap",
                autoAnswer
                  ? autoAnswerStatus === "thinking"
                    ? "border-info/35 bg-info/15 text-info"
                    : "border-accent/35 bg-accent-muted text-accent-text"
                  : "border-border-default bg-surface-elevated/80 text-text-tertiary hover:text-text-secondary",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  !autoAnswer
                    ? "bg-text-tertiary/60"
                    : autoAnswerStatus === "thinking"
                      ? "animate-pulse bg-info"
                      : autoAnswerStatus === "speaking"
                        ? "animate-pulse bg-accent"
                        : "bg-accent",
                )}
              />
              <span>Auto</span>
              {autoAnswer && (
                <span className="hidden font-mono text-[9px] uppercase tracking-[0.04em] opacity-85 lg:inline">
                  {autoAnswerStatus === "thinking"
                    ? "Thinking"
                    : autoAnswerStatus === "speaking"
                      ? "Speaking"
                      : "Listening"}
                </span>
              )}
            </button>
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
                "inline-flex h-7 items-center gap-1.5 rounded-md border px-2 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors cursor-pointer",
                detailsOpen
                  ? "border-accent/35 bg-accent-muted text-accent-text"
                  : "border-border-subtle bg-surface-inset/60 text-text-secondary hover:border-border-default hover:text-text-primary",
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

          {/* Primary generate + reset */}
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
                className="h-8 gap-1 px-2 text-[11px] text-text-secondary hover:bg-destructive-muted hover:text-destructive disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">New</span>
              </Button>
            )}
            <Button
              type={isLoadingGenerate ? "button" : "submit"}
              variant={isLoadingGenerate ? "destructive" : "default"}
              size="sm"
              onClick={isLoadingGenerate ? onStop : undefined}
              title={isLoadingGenerate ? "Stop generating" : "Generate (Enter)"}
              className="gap-1.5"
            >
              {isLoadingGenerate ? (
                <Square className="h-3 w-3" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              {isLoadingGenerate ? "Stop" : "Generate"}
            </Button>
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
