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
import { useInterviewContextSelector } from "@/components/InterviewContextProvider";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { parseResumeFile, RESUME_MAX_CHARS } from "@/lib/resume-parser";
import type { InterviewProfile } from "@/lib/types";
import { cn } from "@/lib/utils";

export type InterviewContextEditorVariant = "default" | "drawer" | "compact";

interface InterviewContextEditorProps {
  variant?: InterviewContextEditorVariant;
  className?: string;
}

function formatProfileOptionLabel(profile: InterviewProfile): string {
  const stage = profile.stage?.trim();
  return stage ? `${profile.name} (${stage})` : profile.name;
}

export function InterviewContextEditor({
  variant = "default",
  className,
}: InterviewContextEditorProps) {
  const profiles = useInterviewContextSelector((s) => s.profiles);
  const activeProfileId = useInterviewContextSelector((s) => s.activeProfileId);
  const profileName = useInterviewContextSelector((s) => s.profileName);
  const interviewNotes = useInterviewContextSelector((s) => s.interviewNotes);
  const attachedResumeLabel = useInterviewContextSelector(
    (s) =>
      s.resumeFileName || (s.resumeText?.trim() ? "Attached resume" : null),
  );
  const jobDescription = useInterviewContextSelector((s) => s.jobDescription);
  const setInterviewNotes = useInterviewContextSelector(
    (s) => s.setInterviewNotes,
  );
  const setJobDescription = useInterviewContextSelector(
    (s) => s.setJobDescription,
  );
  const setResumeParsed = useInterviewContextSelector((s) => s.setResumeParsed);
  const clearResume = useInterviewContextSelector((s) => s.clearResume);
  const selectProfile = useInterviewContextSelector((s) => s.selectProfile);
  const isLoading = useInterviewContextSelector((s) => s.isLoading);
  const isSaving = useInterviewContextSelector((s) => s.isSaving);
  const isSwitchingProfile = useInterviewContextSelector(
    (s) => s.isSwitchingProfile,
  );
  const isHydrated = useInterviewContextSelector((s) => s.isHydrated);
  const isSynced = useInterviewContextSelector((s) => s.isSynced);
  const error = useInterviewContextSelector((s) => s.error);
  const clearError = useInterviewContextSelector((s) => s.clearError);
  const saveContext = useInterviewContextSelector((s) => s.saveContext);
  const fetchContext = useInterviewContextSelector((s) => s.fetchContext);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parseNotice, setParseNotice] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);

  const profileSelectId = useId();

  const isDrawer = variant === "drawer";
  const isCompact = variant === "compact";
  const showHeader = isDrawer || isCompact;
  const isBusy = isLoading || isSwitchingProfile;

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
        isDrawer ? "space-y-3" : isCompact ? "space-y-2" : "space-y-2.5",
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
            {isSaving || isSwitchingProfile ? (
              <span className="inline-flex items-center gap-1 text-text-tertiary">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                <span>{isSwitchingProfile ? "Switching…" : "Saving…"}</span>
              </span>
            ) : error ? (
              <span className="inline-flex items-center gap-1 text-destructive">
                <AlertCircle className="h-3 w-3 shrink-0" aria-hidden />
                <span>Sync error</span>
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

      {error && (
        <div
          role="alert"
          className={cn(
            "flex flex-wrap items-start justify-between gap-2 rounded-md border border-destructive/35 bg-destructive-muted/60 text-destructive",
            isCompact ? "px-2 py-1.5 text-[11px]" : "px-2.5 py-2 text-xs",
          )}
        >
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1 break-words whitespace-normal leading-snug">
              {error}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isBusy || isSaving}
              onClick={() => {
                if (!isHydrated || isSynced) {
                  void fetchContext();
                } else {
                  void saveContext();
                }
              }}
              className="h-6 border-destructive/35 bg-destructive/10 px-2 text-[11px] font-medium text-destructive hover:bg-destructive/20 hover:text-destructive cursor-pointer"
            >
              Retry
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={clearError}
              className="h-6 px-1.5 text-[11px] text-destructive/80 hover:bg-destructive/15 hover:text-destructive cursor-pointer"
            >
              Dismiss
            </Button>
          </div>
        </div>
      )}

      {showHeader && (profiles.length > 0 || profileName.trim()) && (
        <div className="flex items-center gap-2">
          <label
            htmlFor={profileSelectId}
            className="shrink-0 font-mono text-[10px] uppercase tracking-[0.06em] text-text-secondary"
          >
            Profile
          </label>
          <div className="min-w-0 flex-1">
            {profiles.length > 0 ? (
              <Select
                id={profileSelectId}
                aria-label="Active interview profile"
                value={activeProfileId ?? profiles[0]?.id ?? ""}
                disabled={isBusy}
                onChange={(e) => void selectProfile(e.target.value)}
                chevronClassName="right-1.5"
                className={cn(
                  "h-7 bg-surface-elevated/90 pl-2 pr-6 text-xs font-medium",
                  isCompact && overlayInput,
                )}
              >
                {profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {formatProfileOptionLabel(profile)}
                  </option>
                ))}
              </Select>
            ) : (
              <div className="flex h-7 items-center truncate rounded-md border border-border-default bg-surface-elevated/80 px-2 text-xs font-medium text-text-primary">
                {profileName.trim() || "Default Profile"}
              </div>
            )}
          </div>
        </div>
      )}

      <FormField
        label="Interview notes"
        labelClassName="block font-mono text-[10px] uppercase tracking-[0.04em] text-text-secondary"
        className="space-y-1"
      >
        {(fieldProps) => (
          <Textarea
            {...fieldProps}
            name="interview_notes"
            placeholder="Role focus, talking points, or interview topic..."
            className={cn(
              "resize-none text-xs",
              isCompact
                ? cn("min-h-[48px] max-h-[80px] leading-relaxed", overlayInput)
                : isDrawer
                  ? "min-h-[60px] max-h-[104px] border-border-default bg-surface-base/80 leading-relaxed"
                  : "min-h-[60px] max-h-[96px] border-border-default bg-surface-elevated/80 backdrop-blur-[2px]",
            )}
            value={interviewNotes}
            onChange={(e) => setInterviewNotes(e.target.value)}
            disabled={isBusy}
          />
        )}
      </FormField>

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
          disabled={isParsing || isBusy}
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
              "inline-flex items-center gap-1 rounded-md border border-info/30 bg-info/10 py-0.5 pl-2 pr-0.5 font-mono text-[10px] text-info",
              isCompact ? "max-w-[200px]" : "max-w-[240px]",
            )}
          >
            <FileText className="h-3 w-3 shrink-0" aria-hidden />
            <span className="truncate" title={attachedResumeLabel}>
              {attachedResumeLabel}
            </span>
            <button
              type="button"
              className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-full text-info/75 transition-colors hover:bg-info/15 hover:text-info focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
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
        <p role="alert" className="text-[10px] text-destructive">
          {parseError}
        </p>
      )}
      {parseNotice && !parseError && (
        <p role="status" className="text-[10px] text-warning">
          {parseNotice}
        </p>
      )}

      <FormField
        label="Job description"
        labelClassName="block font-mono text-[10px] uppercase tracking-[0.04em] text-text-secondary"
        className="space-y-1"
      >
        {(fieldProps) => (
          <Textarea
            {...fieldProps}
            name="job_description"
            placeholder="Paste the job description..."
            className={cn(
              "resize-none text-xs",
              isCompact
                ? cn("min-h-[48px] max-h-[80px] leading-relaxed", overlayInput)
                : isDrawer
                  ? "min-h-[76px] max-h-[120px] border-border-default bg-surface-base/80 leading-relaxed"
                  : "min-h-[56px] max-h-[84px] border-border-default bg-surface-elevated/80 backdrop-blur-[2px]",
            )}
            value={jobDescription}
            onChange={(e) => setJobDescription(e.target.value)}
            disabled={isBusy}
          />
        )}
      </FormField>
    </div>
  );
}
