"use client";

/** Context toolbar and two-column multi-profile drawer on the full Copilot surface. */

import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  Copy,
  FileText,
  FolderOpen,
  Loader2,
  Plus,
  Square,
} from "lucide-react";
import dynamic from "next/dynamic";
import { memo, type RefObject, useCallback, useEffect, useState } from "react";
import { AutoAnswerToggle } from "@/components/copilot/AutoAnswerToggle";
import { InlineConfirmDeleteProfile } from "@/components/copilot/InlineConfirmDeleteProfile";
import { InlineConfirmReset } from "@/components/copilot/InlineConfirmReset";
import {
  ModelStyleTray,
  ModelStyleTrigger,
} from "@/components/copilot/ModelStyleTray";
import { InterviewContextEditor } from "@/components/InterviewContextEditor";
import { useInterviewContextSelector } from "@/components/InterviewContextProvider";
import { Input } from "@/components/ui/input";
import { Listbox, ListboxOption } from "@/components/ui/listbox";
import { Select } from "@/components/ui/select";
import { shouldDismissOverlayOnEscape } from "@/hooks/useDismissOnEscape";
import { useLiveModelStyle } from "@/hooks/useLiveModelStyle";
import { isEditableTarget } from "@/lib/browser-utils";
import { hasAttachedContext } from "@/lib/prompt-context";
import {
  FLAGS,
  INTERVIEW_STAGE_OPTIONS,
  type SupportingDocument,
} from "@/lib/types";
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
  onSubmit: (e: React.SubmitEvent<HTMLFormElement>) => void;
  onStop: (e?: React.MouseEvent<HTMLButtonElement>) => void;
  onNewSession?: () => void;
  onOpenLlmSettings?: () => void;
  hasSessionData?: boolean;
  hasTranscript?: boolean;
}

function buildProfileSubtitle(profile: {
  name: string;
  company: string | null;
  stage: string | null;
  resumeFileName: string | null;
  supportingDocs?: SupportingDocument[];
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
  const hasResume = Boolean(profile.resumeFileName?.trim());
  if (profile.resumeFileName?.trim()) {
    parts.push(profile.resumeFileName.trim());
  }
  const supportingCount = profile.supportingDocs?.length ?? 0;
  if (supportingCount > 0) {
    const unit = supportingCount === 1 ? "doc" : "docs";
    parts.push(
      hasResume ? `+${supportingCount} ${unit}` : `${supportingCount} ${unit}`,
    );
  }
  return parts.length > 0 ? parts.join(" · ") : "No stage or resume yet";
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
  onOpenLlmSettings,
  hasSessionData = false,
  hasTranscript = false,
}: ContextCardProps) {
  const profiles = useInterviewContextSelector((s) => s.profiles);
  const activeProfileId = useInterviewContextSelector((s) => s.activeProfileId);
  const profileName = useInterviewContextSelector((s) => s.profileName);
  const company = useInterviewContextSelector((s) => s.company);
  const stage = useInterviewContextSelector((s) => s.stage);
  const resumeFileName = useInterviewContextSelector((s) => s.resumeFileName);
  const supportingDocs = useInterviewContextSelector((s) => s.supportingDocs);
  const attached = useInterviewContextSelector((s) =>
    hasAttachedContext({
      resumeText: s.resumeText,
      jobDescription: s.jobDescription,
      supportingDocs: s.supportingDocs,
    }),
  );
  const activeDocCount = useInterviewContextSelector((s) => {
    const enabledSupportingCount = s.supportingDocs.filter(
      (doc) => doc.enabled && doc.content.trim(),
    ).length;
    return (s.resumeText?.trim() ? 1 : 0) + enabledSupportingCount;
  });
  const setProfileName = useInterviewContextSelector((s) => s.setProfileName);
  const setCompany = useInterviewContextSelector((s) => s.setCompany);
  const setStage = useInterviewContextSelector((s) => s.setStage);
  const selectProfile = useInterviewContextSelector((s) => s.selectProfile);
  const createProfile = useInterviewContextSelector((s) => s.createProfile);
  const duplicateProfile = useInterviewContextSelector(
    (s) => s.duplicateProfile,
  );
  const deleteProfile = useInterviewContextSelector((s) => s.deleteProfile);
  const isLoading = useInterviewContextSelector((s) => s.isLoading);
  const isSaving = useInterviewContextSelector((s) => s.isSaving);
  const isSwitchingProfile = useInterviewContextSelector(
    (s) => s.isSwitchingProfile,
  );
  const isSynced = useInterviewContextSelector((s) => s.isSynced);
  const maxProfiles = useInterviewContextSelector((s) => s.maxProfiles);
  const error = useInterviewContextSelector((s) => s.error);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [styleTrayOpen, setStyleTrayOpen] = useState(false);
  const {
    savedProviders,
    activeProviderId,
    activeModelLabel,
    preferences,
    switchingProviderId,
    providerError,
    selectProvider,
    updatePreferences,
  } = useLiveModelStyle();

  const handleToggleDetails = useCallback(() => {
    setDetailsOpen((open) => {
      const next = !open;
      if (next) setStyleTrayOpen(false);
      return next;
    });
  }, []);

  const handleToggleStyleTray = useCallback(() => {
    setStyleTrayOpen((open) => {
      const next = !open;
      if (next) setDetailsOpen(false);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!styleTrayOpen || typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!shouldDismissOverlayOnEscape(event, document)) return;
      if (isEditableTarget(document.activeElement)) return;
      setStyleTrayOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [styleTrayOpen]);

  const isSummarizing = isLoadingGenerate && activeFlag === FLAGS.SUMMARIZER;
  const isCopilotGenerating = isLoadingGenerate && !isSummarizing;
  const isBusy = isLoading || isSwitchingProfile;
  const atProfileLimit = profiles.length >= maxProfiles;
  const activeDisplayName = profileName.trim() || "Default Profile";

  const hasCustomStage =
    Boolean(stage.trim()) &&
    !(INTERVIEW_STAGE_OPTIONS as readonly string[]).includes(stage.trim());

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

          {/* Secondary context & model/style switcher toggles */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden />
            <ModelStyleTrigger
              variant="default"
              activeModelLabel={activeModelLabel}
              answerLength={preferences.answerLength}
              open={styleTrayOpen}
              onToggle={handleToggleStyleTray}
              controlsId="copilot-model-style-tray"
            />
            <button
              type="button"
              onClick={handleToggleDetails}
              title={
                error
                  ? `Active profile: ${activeDisplayName} — sync error: ${error}`
                  : activeDocCount > 0
                    ? `Active profile: ${activeDisplayName} (${activeDocCount} ${activeDocCount === 1 ? "document" : "documents"} active)`
                    : attached
                      ? `Active profile: ${activeDisplayName} (context attached)`
                      : `Active profile: ${activeDisplayName} — click to switch or edit context`
              }
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap",
                detailsOpen
                  ? "border-accent/40 bg-accent-muted text-accent-text"
                  : error
                    ? "border-destructive/45 bg-destructive-muted/60 text-destructive hover:bg-destructive-muted"
                    : "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
              )}
              aria-expanded={detailsOpen}
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>Context:</span>
              <span
                className={cn(
                  "max-w-[160px] truncate",
                  error && !detailsOpen
                    ? "text-destructive"
                    : "text-text-primary",
                )}
              >
                {activeDisplayName}
              </span>
              {!error && activeDocCount > 0 && (
                <span className="font-mono text-[11px] text-accent-text">
                  · {activeDocCount} {activeDocCount === 1 ? "doc" : "docs"}
                </span>
              )}
              {error ? (
                <span
                  data-testid="context-toggle-error-indicator"
                  className="inline-flex shrink-0 items-center text-destructive"
                >
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="sr-only">Context sync error</span>
                </span>
              ) : attached ? (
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
                <InlineConfirmReset
                  size="default"
                  onConfirm={onNewSession}
                  disabled={!hasSessionData && !isLoadingGenerate}
                  title="Start a new session (clears transcript, outputs, history & Ask AI chat)"
                  ariaLabel="Start a new session"
                />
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

        {styleTrayOpen && (
          <ModelStyleTray
            id="copilot-model-style-tray"
            variant="default"
            savedProviders={savedProviders}
            activeProviderId={activeProviderId}
            switchingProviderId={switchingProviderId}
            providerError={providerError}
            preferences={preferences}
            onSelectProvider={(id) => void selectProvider(id)}
            onUpdatePreferences={updatePreferences}
            onOpenSettings={onOpenLlmSettings}
          />
        )}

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
                  onClick={() => void createProfile()}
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

              {profiles.length === 0 ? (
                <div className="flex max-h-[256px] flex-col divide-y divide-border-subtle overflow-y-auto custom-scrollbar">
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
                        supportingDocs,
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                <Listbox
                  value={activeProfileId}
                  onValueChange={(id) => void selectProfile(id)}
                  orientation="vertical"
                  aria-label="Interview profiles"
                  className="flex max-h-[256px] flex-col divide-y divide-border-subtle overflow-y-auto custom-scrollbar"
                >
                  {profiles.map((profile) => {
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
                          supportingDocs,
                        })
                      : buildProfileSubtitle(profile);

                    return (
                      <ListboxOption
                        key={profile.id}
                        value={profile.id}
                        disabled={isBusy}
                        className={cn(
                          "flex flex-col gap-0.5 border-l-2 px-3 py-2 text-left transition-colors cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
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
                      </ListboxOption>
                    );
                  })}
                </Listbox>
              )}
            </aside>

            {/* Right Column: Active Profile Details & Shared Context Editor */}
            <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3">
              {/* Profile Metadata & Actions Header */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-[220px] flex-1 flex-wrap items-center gap-2">
                  <Input
                    type="text"
                    aria-label="Profile name"
                    placeholder="Profile name (e.g. Stripe · Staff Backend)"
                    maxLength={120}
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    disabled={isBusy}
                    className="h-8 w-52 flex-1 min-w-[160px] max-w-[260px] bg-surface-elevated/80 px-2.5 py-1 text-xs font-semibold placeholder:font-normal"
                  />
                  <Input
                    type="text"
                    aria-label="Company"
                    placeholder="Company"
                    maxLength={120}
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                    disabled={isBusy}
                    className="h-8 w-32 bg-surface-elevated/80 px-2.5 py-1 text-xs"
                  />
                  <Select
                    aria-label="Interview stage"
                    value={stage}
                    onChange={(e) => setStage(e.target.value)}
                    disabled={isBusy}
                    className="h-8 w-auto bg-surface-elevated/80 pl-2.5 pr-7 text-xs"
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
                  </Select>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    data-testid="context-status-indicator"
                    className={cn(
                      "mr-1 inline-flex items-center gap-1.5 font-mono text-[10px]",
                      isSaving || isSwitchingProfile
                        ? "text-text-secondary"
                        : error
                          ? "text-destructive"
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
                    ) : error ? (
                      <>
                        <AlertCircle className="h-3 w-3 shrink-0" aria-hidden />
                        <span>Sync error</span>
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
                    onClick={() => void duplicateProfile()}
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

                  <InlineConfirmDeleteProfile
                    profileId={activeProfileId}
                    profileName={activeDisplayName}
                    disabled={isBusy}
                    onConfirm={(id) => void deleteProfile(id)}
                  />
                </div>
              </div>

              <InterviewContextEditor variant="default" />
            </div>
          </div>
        )}
      </form>
    </div>
  );
});
