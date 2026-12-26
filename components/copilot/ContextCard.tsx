"use client";

/** Context toolbar and two-column multi-profile drawer on the full Copilot surface. */

import {
  ArrowRight,
  ChevronDown,
  Copy,
  FileText,
  FolderOpen,
  Loader2,
  Plus,
  RotateCcw,
  Square,
  Trash2,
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
import {
  FLAGS,
  INTERVIEW_STAGE_OPTIONS,
  type InterviewProfile,
  MAX_INTERVIEW_PROFILES,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const RecorderTranscriber = dynamic(() => import("@/components/recorder"), {
  ssr: false,
  loading: () => (
    <div className="h-8 w-28 shrink-0 animate-skeleton rounded-md" />
  ),
});

interface ContextCardProps {
  profiles: InterviewProfile[];
  activeProfileId: string | null;
  profileName: string;
  onProfileNameChange: (value: string) => void;
  company: string;
  onCompanyChange: (value: string) => void;
  stage: string;
  onStageChange: (value: string) => void;
  interviewNotes: string;
  onInterviewNotesChange: (value: string) => void;
  resumeText: string | null;
  resumeFileName: string | null;
  jobDescription: string;
  onJobDescriptionChange: (value: string) => void;
  onResumeParsed: (text: string, fileName: string) => void;
  onClearResume: () => void;
  onSelectProfile: (profileId: string) => void;
  onCreateProfile: () => void;
  onDuplicateProfile: () => void;
  onDeleteProfile: (profileId: string) => void;
  isSaving?: boolean;
  isLoading?: boolean;
  isSwitchingProfile?: boolean;
  isSynced?: boolean;
  maxProfiles?: number;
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

function buildProfileSubtitle(profile: {
  name: string;
  company: string | null;
  stage: string | null;
  resumeFileName: string | null;
}): string {
  const parts: string[] = [];
  const companyTrim = profile.company?.trim();
  if (
    companyTrim &&
    !profile.name.toLowerCase().includes(companyTrim.toLowerCase())
  ) {
    parts.push(companyTrim);
  }
  if (profile.stage?.trim()) {
    parts.push(profile.stage.trim());
  }
  if (profile.resumeFileName?.trim()) {
    parts.push(profile.resumeFileName.trim());
  }
  return parts.length > 0 ? parts.join(" · ") : "No stage or resume yet";
}

export const ContextCard = memo(function ContextCard({
  profiles,
  activeProfileId,
  profileName,
  onProfileNameChange,
  company,
  onCompanyChange,
  stage,
  onStageChange,
  interviewNotes,
  onInterviewNotesChange,
  resumeText,
  resumeFileName,
  jobDescription,
  onJobDescriptionChange,
  onResumeParsed,
  onClearResume,
  onSelectProfile,
  onCreateProfile,
  onDuplicateProfile,
  onDeleteProfile,
  isSaving = false,
  isLoading = false,
  isSwitchingProfile = false,
  isSynced = false,
  maxProfiles = MAX_INTERVIEW_PROFILES,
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
  const isBusy = isLoading || isSwitchingProfile;
  const atProfileLimit = profiles.length >= maxProfiles;
  const activeDisplayName = profileName.trim() || "Default Profile";

  const hasCustomStage =
    Boolean(stage.trim()) &&
    !(INTERVIEW_STAGE_OPTIONS as readonly string[]).includes(stage.trim());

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

          {/* Secondary context & profile switcher toggle */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden />
            <button
              type="button"
              onClick={() => setDetailsOpen((open) => !open)}
              title={
                attached
                  ? `Active profile: ${activeDisplayName} (resume / JD attached)`
                  : `Active profile: ${activeDisplayName} — click to switch or edit context`
              }
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap",
                detailsOpen
                  ? "border-accent/40 bg-accent-muted text-accent-text"
                  : "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
              )}
              aria-expanded={detailsOpen}
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>Context:</span>
              <span className="max-w-[160px] truncate text-text-primary">
                {activeDisplayName}
              </span>
              {attached ? (
                <span
                  aria-hidden
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                />
              ) : (
                <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />
              )}
              <ChevronDown
                className={cn(
                  "h-3 w-3 shrink-0 transition-transform",
                  detailsOpen && "rotate-180",
                )}
              />
            </button>
            {(isSaving || isSwitchingProfile) && (
              <span className="inline-flex items-center gap-1 font-mono text-[10px] text-text-tertiary">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span className="hidden md:inline">
                  {isSwitchingProfile ? "Switching" : "Saving"}
                </span>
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
          <div className="flex flex-col border-t border-border-default bg-surface-raised/60 md:flex-row">
            {/* Left Column: Cloud-Synced Profile Rail */}
            <aside className="flex w-full shrink-0 flex-col border-b border-border-default bg-surface-inset/50 md:w-[260px] md:border-b-0 md:border-r">
              <div className="flex items-center justify-between gap-2 border-b border-border-default px-3 py-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-text-secondary">
                  Interview Profiles (Synced)
                </span>
                <button
                  type="button"
                  onClick={onCreateProfile}
                  disabled={isBusy || atProfileLimit}
                  title={
                    atProfileLimit
                      ? `Maximum ${maxProfiles} profiles reached`
                      : "Create new interview profile"
                  }
                  className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border-default bg-surface-overlay/80 px-2 font-mono text-[10px] font-medium text-text-primary transition-colors hover:bg-surface-overlay disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                >
                  <Plus className="h-3 w-3" aria-hidden />
                  <span>New</span>
                </button>
              </div>

              <div
                className="flex max-h-[256px] flex-col divide-y divide-border-subtle overflow-y-auto custom-scrollbar"
                role="listbox"
                aria-label="Interview profiles"
              >
                {profiles.length === 0 ? (
                  <div className="border-l-2 border-accent bg-surface-overlay/70 px-3 py-2">
                    <div className="truncate text-xs font-medium text-text-primary">
                      {activeDisplayName}
                    </div>
                    <div className="truncate text-[11px] text-text-secondary">
                      {buildProfileSubtitle({
                        name: activeDisplayName,
                        company: company || null,
                        stage: stage || null,
                        resumeFileName,
                      })}
                    </div>
                  </div>
                ) : (
                  profiles.map((profile) => {
                    const isSelected = profile.id === activeProfileId;
                    const displayTitle = isSelected
                      ? activeDisplayName
                      : profile.name;
                    const subtitle = isSelected
                      ? buildProfileSubtitle({
                          name: activeDisplayName,
                          company: company || null,
                          stage: stage || null,
                          resumeFileName,
                        })
                      : buildProfileSubtitle(profile);

                    return (
                      <button
                        key={profile.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={isBusy}
                        onClick={() => onSelectProfile(profile.id)}
                        className={cn(
                          "flex flex-col gap-0.5 border-l-2 px-3 py-2 text-left transition-colors cursor-pointer disabled:cursor-not-allowed",
                          isSelected
                            ? "border-accent bg-surface-overlay/80"
                            : "border-transparent hover:bg-surface-overlay/45",
                        )}
                      >
                        <span className="truncate text-xs font-medium text-text-primary">
                          {displayTitle}
                        </span>
                        <span className="truncate text-[11px] text-text-secondary">
                          {subtitle}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Right Column: Active Profile Details & Context Inputs */}
            <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3">
              {/* Profile Metadata & Actions Header */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-[220px] flex-1 flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label="Profile name"
                    placeholder="Profile name (e.g. Stripe · Staff Backend)"
                    maxLength={120}
                    value={profileName}
                    onChange={(e) => onProfileNameChange(e.target.value)}
                    disabled={isBusy}
                    className="h-8 w-52 flex-1 min-w-[160px] max-w-[260px] rounded-md border border-border-default bg-surface-elevated/80 px-2.5 text-xs font-semibold text-text-primary placeholder:font-normal placeholder:text-text-tertiary focus:border-accent/60 focus:outline-none disabled:opacity-50"
                  />
                  <input
                    type="text"
                    aria-label="Company"
                    placeholder="Company"
                    maxLength={120}
                    value={company}
                    onChange={(e) => onCompanyChange(e.target.value)}
                    disabled={isBusy}
                    className="h-8 w-32 rounded-md border border-border-default bg-surface-elevated/80 px-2.5 text-xs text-text-primary placeholder:text-text-tertiary focus:border-accent/60 focus:outline-none disabled:opacity-50"
                  />
                  <div className="relative">
                    <select
                      aria-label="Interview stage"
                      value={stage}
                      onChange={(e) => onStageChange(e.target.value)}
                      disabled={isBusy}
                      className="h-8 cursor-pointer appearance-none rounded-md border border-border-default bg-surface-elevated/80 pl-2.5 pr-7 text-xs text-text-primary focus:border-accent/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <option value="">Stage…</option>
                      {INTERVIEW_STAGE_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                      {hasCustomStage && (
                        <option value={stage.trim()}>{stage.trim()}</option>
                      )}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-secondary"
                      aria-hidden
                    />
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={cn(
                      "mr-1 inline-flex items-center gap-1.5 font-mono text-[10px]",
                      isSaving || isSwitchingProfile
                        ? "text-text-secondary"
                        : isSynced
                          ? "text-accent-text"
                          : "text-text-tertiary",
                    )}
                  >
                    {isSaving || isSwitchingProfile ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>
                          {isSwitchingProfile ? "Switching" : "Saving"}
                        </span>
                      </>
                    ) : isSynced ? (
                      <>
                        <span
                          className="h-1.5 w-1.5 rounded-full bg-accent"
                          aria-hidden
                        />
                        <span>Synced</span>
                      </>
                    ) : (
                      <>
                        <span
                          className="h-1.5 w-1.5 rounded-full bg-text-tertiary"
                          aria-hidden
                        />
                        <span>Editing</span>
                      </>
                    )}
                  </span>

                  <button
                    type="button"
                    onClick={onDuplicateProfile}
                    disabled={isBusy || atProfileLimit}
                    title={
                      atProfileLimit
                        ? `Maximum ${maxProfiles} profiles reached`
                        : "Duplicate profile"
                    }
                    aria-label="Duplicate profile"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-surface-overlay/70 text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (activeProfileId) onDeleteProfile(activeProfileId);
                    }}
                    disabled={isBusy || !activeProfileId}
                    title="Delete profile"
                    aria-label="Delete profile"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border-default bg-surface-overlay/70 text-text-secondary transition-colors hover:border-destructive/40 hover:bg-destructive-muted hover:text-destructive disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Interview Notes */}
              <div>
                <Label
                  htmlFor="interview_notes"
                  className="mb-1 block font-mono text-[10px] uppercase tracking-[0.06em] text-text-secondary"
                >
                  Interview notes
                </Label>
                <Textarea
                  id="interview_notes"
                  placeholder="Role focus, talking points, or interview topic..."
                  className="min-h-[60px] max-h-[96px] resize-none border-border-default bg-surface-elevated/80 text-xs backdrop-blur-[2px]"
                  value={interviewNotes}
                  onChange={(e) => onInterviewNotesChange(e.target.value)}
                  disabled={isBusy}
                />
              </div>

              {/* Upload Resume & Attached File Chip */}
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
                  className="h-7 gap-1.5 text-[11px]"
                  disabled={isParsing || isBusy}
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
                  <span className="inline-flex h-7 max-w-[240px] items-center gap-1.5 rounded-md border border-border-default bg-surface-overlay/80 px-2 font-mono text-[11px] text-text-primary">
                    <FileText className="h-3 w-3 shrink-0 text-accent-text" />
                    <span className="truncate" title={resumeFileName}>
                      {resumeFileName}
                    </span>
                    <button
                      type="button"
                      className="ml-0.5 shrink-0 text-text-tertiary hover:text-text-primary cursor-pointer"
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

              {/* Job Description */}
              <div>
                <Label
                  htmlFor="job_description"
                  className="mb-1 block font-mono text-[10px] uppercase tracking-[0.06em] text-text-secondary"
                >
                  Job description
                </Label>
                <Textarea
                  id="job_description"
                  placeholder="Paste the job description..."
                  className="min-h-[56px] max-h-[84px] resize-none border-border-default bg-surface-elevated/80 text-xs backdrop-blur-[2px]"
                  value={jobDescription}
                  onChange={(e) => onJobDescriptionChange(e.target.value)}
                  disabled={isBusy}
                />
              </div>
            </div>
          </div>
        )}
      </form>
    </div>
  );
});
