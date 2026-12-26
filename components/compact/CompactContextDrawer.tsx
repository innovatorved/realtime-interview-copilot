"use client";

/** Compact Mode context drawer: profile selector, active resume/JD indicators,
 *  and quick notes editor. Pure presentational — parent owns state & handlers. */

import { ChevronDown, FileText, Loader2 } from "lucide-react";
import { overlayInput } from "@/components/compact/compactTextStyles";
import { Textarea } from "@/components/ui/textarea";
import type { InterviewProfile } from "@/lib/types";
import { cn } from "@/lib/utils";

interface CompactContextDrawerProps {
  profiles: InterviewProfile[];
  activeProfileId: string | null;
  activeProfileName?: string;
  onSelectProfile: (profileId: string) => void;
  bg: string;
  onChange: (value: string) => void;
  resumeFileName?: string | null;
  hasJobDescription?: boolean;
  isSwitchingProfile?: boolean;
  isSaving?: boolean;
}

function formatCompactOptionLabel(profile: InterviewProfile): string {
  const stage = profile.stage?.trim();
  return stage ? `${profile.name} (${stage})` : profile.name;
}

export function CompactContextDrawer({
  profiles,
  activeProfileId,
  activeProfileName = "Default Profile",
  onSelectProfile,
  bg,
  onChange,
  resumeFileName = null,
  hasJobDescription = false,
  isSwitchingProfile = false,
  isSaving = false,
}: CompactContextDrawerProps) {
  const hasResume = Boolean(resumeFileName?.trim());

  return (
    <div
      data-clickable
      className="app-toolbar space-y-2 border-t border-border-subtle px-3 py-2"
    >
      {/* Compact Profile Switcher Row */}
      <div className="flex items-center gap-2">
        <label
          htmlFor="compact-profile-select"
          className="shrink-0 font-mono text-[10px] uppercase tracking-[0.06em] text-text-secondary"
        >
          Profile
        </label>
        <div className="relative flex-1 min-w-0">
          {profiles.length > 0 ? (
            <select
              id="compact-profile-select"
              aria-label="Active interview profile"
              value={activeProfileId ?? profiles[0]?.id ?? ""}
              disabled={isSwitchingProfile}
              onChange={(e) => onSelectProfile(e.target.value)}
              className={cn(
                "h-7 w-full cursor-pointer appearance-none rounded-md border border-border-default bg-surface-elevated/90 pl-2 pr-6 text-xs font-medium text-text-primary focus:border-accent/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50",
                overlayInput,
              )}
            >
              {profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {formatCompactOptionLabel(profile)}
                </option>
              ))}
            </select>
          ) : (
            <div className="flex h-7 items-center rounded-md border border-border-default bg-surface-elevated/80 px-2 text-xs font-medium text-text-primary truncate">
              {activeProfileName}
            </div>
          )}
          {profiles.length > 0 && (
            <ChevronDown
              className="pointer-events-none absolute right-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-secondary"
              aria-hidden
            />
          )}
        </div>
        {(isSwitchingProfile || isSaving) && (
          <Loader2
            className="h-3.5 w-3.5 shrink-0 animate-spin text-text-tertiary"
            aria-label={isSwitchingProfile ? "Switching profile" : "Saving"}
          />
        )}
      </div>

      {/* Attached Resume & JD Indicator Strip */}
      <div className="flex items-center justify-between gap-2 rounded-md border border-border-default bg-surface-inset/70 px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileText
            className={cn(
              "h-3.5 w-3.5 shrink-0",
              hasResume ? "text-accent-text" : "text-text-tertiary",
            )}
            aria-hidden
          />
          <span
            className={cn(
              "truncate font-mono text-[11px]",
              hasResume ? "text-text-primary" : "text-text-tertiary",
            )}
            title={resumeFileName ?? undefined}
          >
            {hasResume ? resumeFileName : "No resume attached"}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {hasResume && (
            <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-accent-text">
              Attached
            </span>
          )}
          {hasJobDescription && (
            <span className="rounded border border-accent/30 bg-accent-muted px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.06em] text-accent-text">
              JD
            </span>
          )}
        </div>
      </div>

      {/* Quick Notes Editor */}
      <Textarea
        id="compact-interview-notes"
        name="compactInterviewNotes"
        aria-label="Interview notes"
        placeholder="Quick interview notes or talking points…"
        disabled={isSwitchingProfile}
        className={cn(
          "max-h-[84px] min-h-[56px] resize-none text-xs leading-relaxed",
          overlayInput,
        )}
        value={bg}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
