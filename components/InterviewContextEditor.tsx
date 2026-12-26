"use client";

/**
 * Shared interview context editor (notes, resume upload/clear, job description).
 * Bound directly to InterviewContextProvider so Copilot, Ask AI, and Compact
 * mode stay in sync with debounced auto-save and sessionStorage draft sync.
 */

import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Loader2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useId, useRef, useState } from "react";
import { overlayInput } from "@/components/compact/compactTextStyles";
import { useInterviewContext } from "@/components/InterviewContextProvider";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { parseResumeFile, RESUME_MAX_CHARS } from "@/lib/resume-parser";
import { cn } from "@/lib/utils";

export type InterviewContextEditorVariant = "default" | "drawer" | "compact";

interface InterviewContextEditorProps {
  variant?: InterviewContextEditorVariant;
  className?: string;
}

export function InterviewContextEditor({
  variant = "default",
  className,
}: InterviewContextEditorProps) {
  const {
    interviewNotes,
    resumeText,
    resumeFileName,
    jobDescription,
    setInterviewNotes,
    setJobDescription,
    setResumeParsed,
    clearResume,
    isLoading,
    isSaving,
    isHydrated,
    error,
  } = useInterviewContext();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parseNotice, setParseNotice] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);

  const notesId = useId();
  const jdId = useId();

  const isDrawer = variant === "drawer";
  const isCompact = variant === "compact";
  const showHeader = isDrawer || isCompact;
  const attachedResumeLabel =
    resumeFileName || (resumeText?.trim() ? "Attached resume" : null);

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setParseError(null);
    setParseNotice(null);
    setIsParsing(true);
    try {
      const { text, fileName, truncated } = await parseResumeFile(file);
      setResumeParsed(text, fileName);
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
    <div
      className={cn(
        isDrawer
          ? "space-y-3"
          : isCompact
            ? "space-y-2"
            : "space-y-2 border-t border-border-default px-3 py-2",
        className,
      )}
    >
      {showHeader && (
        <div
          className={cn(
            "flex items-center justify-between gap-2 border-b border-border-subtle",
            isDrawer ? "pb-2" : "pb-1.5",
          )}
        >
          <span
            className={cn(
              "font-medium text-text-primary",
              isDrawer ? "text-xs" : "text-[11px]",
            )}
          >
            Interview context
          </span>
          <div className="flex items-center gap-1.5 font-mono text-[10px]">
            {isSaving ? (
              <span className="inline-flex items-center gap-1 text-text-tertiary">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                <span>Saving…</span>
              </span>
            ) : error ? (
              <span
                className="inline-flex max-w-[200px] items-center gap-1 truncate text-destructive"
                title={error}
              >
                <AlertCircle className="h-3 w-3 shrink-0" aria-hidden />
                <span className="truncate">{error}</span>
              </span>
            ) : isHydrated ? (
              <span className="inline-flex items-center gap-1 text-accent-text">
                <CheckCircle2 className="h-3 w-3" aria-hidden />
                <span>Saved</span>
              </span>
            ) : null}
          </div>
        </div>
      )}

      <div>
        <Label
          htmlFor={notesId}
          className="mb-1 block font-mono text-[10px] uppercase tracking-[0.04em] text-text-secondary"
        >
          Interview notes
        </Label>
        <Textarea
          id={notesId}
          placeholder="Role focus, talking points, or interview topic..."
          className={cn(
            "resize-none text-xs",
            isCompact
              ? cn("min-h-[48px] max-h-[80px] leading-relaxed", overlayInput)
              : isDrawer
                ? "min-h-[60px] max-h-[104px] border-border-default bg-surface-base/80 leading-relaxed"
                : "min-h-[64px] max-h-[96px] border-border-default bg-surface-elevated/80 backdrop-blur-[2px]",
          )}
          value={interviewNotes}
          onChange={(e) => setInterviewNotes(e.target.value)}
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
          className={cn(
            "gap-1.5",
            isDrawer ? "h-7 px-2.5 text-[11px]" : "h-7 text-[10px]",
          )}
          disabled={isParsing || isLoading}
          onClick={() => fileInputRef.current?.click()}
        >
          {isParsing ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          ) : (
            <Upload className="h-3 w-3" aria-hidden />
          )}
          Upload resume
        </Button>
        {attachedResumeLabel && (
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border border-info/30 bg-info/10 px-2 py-1 font-mono text-[10px] text-info",
              isCompact ? "max-w-[200px]" : "max-w-[240px]",
            )}
          >
            <FileText className="h-3 w-3 shrink-0" aria-hidden />
            <span className="truncate" title={attachedResumeLabel}>
              {attachedResumeLabel}
            </span>
            <button
              type="button"
              className="shrink-0 rounded-full p-0.5 text-info/75 transition-colors hover:text-info focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              aria-label="Clear resume"
              title="Remove resume"
              onClick={() => {
                setParseNotice(null);
                setParseError(null);
                clearResume();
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
          htmlFor={jdId}
          className="mb-1 block font-mono text-[10px] uppercase tracking-[0.04em] text-text-secondary"
        >
          Job description
        </Label>
        <Textarea
          id={jdId}
          placeholder="Paste the job description..."
          className={cn(
            "resize-none text-xs",
            isCompact
              ? cn("min-h-[48px] max-h-[80px] leading-relaxed", overlayInput)
              : isDrawer
                ? "min-h-[76px] max-h-[120px] border-border-default bg-surface-base/80 leading-relaxed"
                : "min-h-[56px] max-h-[80px] border-border-default bg-surface-elevated/80 backdrop-blur-[2px]",
          )}
          value={jobDescription}
          onChange={(e) => setJobDescription(e.target.value)}
          disabled={isLoading}
        />
      </div>
    </div>
  );
}
