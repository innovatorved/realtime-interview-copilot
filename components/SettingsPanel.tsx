"use client";

import {
  ArrowLeft,
  Cpu,
  Download,
  Keyboard,
  LifeBuoy,
  ListChecks,
  Mic,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useAppBackdrop } from "@/components/AppBackdropContext";
import {
  hasAcceptedCurrentTerms,
  TermsPrivacyModal,
} from "@/components/legal/TermsPrivacyModal";
import type { SettingsSection } from "@/components/settings/constants";
import { HelpSupportSection } from "@/components/settings/HelpSupportSection";
import { LlmSettingsSection } from "@/components/settings/LlmSettingsSection";
import { PrivacySettingsSection } from "@/components/settings/PrivacySettingsSection";
import { PromptsSettingsSection } from "@/components/settings/PromptsSettingsSection";
import { ShortcutsSettingsSection } from "@/components/settings/ShortcutsSettingsSection";
import { SttSettingsSection } from "@/components/settings/SttSettingsSection";
import { UpdatesSettingsSection } from "@/components/settings/UpdatesSettingsSection";
import type { UpdaterStatusPayload } from "@/electron";
import { useClientReady } from "@/hooks/useClientReady";
import { type ByokStatus, getByokStatus, isByokReady } from "@/lib/byok-local";
import { cn } from "@/lib/utils";

interface SettingsPanelProps {
  onBack?: () => void;
  initialSection?: SettingsSection;
  onOpenPreflight?: () => void;
}

export default function SettingsPanel({
  onBack,
  initialSection,
  onOpenPreflight,
}: SettingsPanelProps = {}) {
  const ready = useClientReady();
  const { isElectron } = useAppBackdrop();
  const [status, setStatus] = useState<ByokStatus | null>(null);
  const [activeSection, setActiveSection] = useState<SettingsSection>(
    initialSection ?? "llm",
  );
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [termsOpen, setTermsOpen] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [updaterStateType, setUpdaterStateType] = useState<
    UpdaterStatusPayload["type"] | null
  >(null);

  const refreshStatus = useCallback(async () => {
    const next = await getByokStatus();
    setStatus(next);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setTermsAccepted(hasAcceptedCurrentTerms());
    void refreshStatus();

    const onUpdated = () => {
      void refreshStatus();
    };
    window.addEventListener("byok:updated", onUpdated);

    const api = window.electronAPI;
    if (api?.updaterGetStatus) {
      void api.updaterGetStatus().then((s) => setUpdaterStateType(s.type));
    }
    const unsubUpdater = api?.onUpdaterStatus?.((s) =>
      setUpdaterStateType(s.type),
    );

    return () => {
      window.removeEventListener("byok:updated", onUpdated);
      unsubUpdater?.();
    };
  }, [refreshStatus]);

  useEffect(() => {
    if (initialSection) {
      setActiveSection(initialSection);
    }
  }, [initialSection]);

  if (!ready) return null;

  const byokReady = isByokReady(status);
  const llmConfigured = Boolean(status?.openai);
  const sttConfigured =
    status?.sttProvider === "deepgram"
      ? Boolean(status.deepgram)
      : Boolean(status?.openaiStt?.effectiveKeyConfigured);

  const navSections: Array<{
    id: SettingsSection;
    label: string;
    icon: typeof Cpu;
    statusDot?: "ready" | "missing";
  }> = [
    {
      id: "llm",
      label: "AI Provider",
      icon: Cpu,
      statusDot: llmConfigured ? "ready" : "missing",
    },
    {
      id: "stt",
      label: "Speech-to-Text",
      icon: Mic,
      statusDot: sttConfigured ? "ready" : "missing",
    },
    { id: "prompts", label: "System Prompts", icon: Sparkles },
    { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
    { id: "privacy", label: "Privacy & Data", icon: ShieldCheck },
    {
      id: "updates",
      label: "App & Updates",
      icon: Download,
      statusDot:
        updaterStateType === "available" ||
        updaterStateType === "downloading" ||
        updaterStateType === "downloaded"
          ? "ready"
          : undefined,
    },
    { id: "help", label: "Help & Support", icon: LifeBuoy },
  ];

  const selectSection = (section: SettingsSection) => {
    setActiveSection(section);
    setError(null);
    setInfo(null);
  };

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-surface-base text-text-primary">
      <TermsPrivacyModal
        isOpen={termsOpen}
        onClose={() => setTermsOpen(false)}
      />

      {/* Full-Height Fixed Settings Sidebar */}
      <aside
        aria-label="Settings sections"
        className="flex h-full w-[224px] shrink-0 flex-col border-r border-border-default bg-surface-raised"
      >
        <div className="shrink-0 space-y-2 border-b border-border-subtle px-4 py-3.5">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
              Back to workspace
            </button>
          )}
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-text-primary">
              Settings
            </h1>
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-text-secondary">
              <span
                aria-hidden
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  byokReady ? "bg-accent" : "bg-warning",
                )}
              />
              {byokReady ? "Ready" : "Setup"}
            </span>
          </div>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto p-2.5 custom-scrollbar">
          {navSections.map((section) => {
            const Icon = section.icon;
            const selected = activeSection === section.id;
            return (
              <button
                key={section.id}
                type="button"
                onClick={() => selectSection(section.id)}
                className={cn(
                  "relative flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-[13px] transition-colors cursor-pointer",
                  selected
                    ? "bg-surface-active text-text-primary font-medium before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-accent"
                    : "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon
                    className={cn(
                      "h-4 w-4 shrink-0",
                      selected ? "text-accent-text" : "text-text-tertiary",
                    )}
                    aria-hidden
                  />
                  <span className="truncate">{section.label}</span>
                </span>
                {section.statusDot && (
                  <span
                    aria-hidden
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      section.statusDot === "ready"
                        ? "bg-accent"
                        : "bg-warning",
                    )}
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="mt-auto shrink-0 space-y-2.5 border-t border-border-subtle px-4 py-3">
          {onOpenPreflight && (
            <button
              type="button"
              onClick={onOpenPreflight}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-border-default bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-text-primary transition-colors hover:bg-surface-overlay cursor-pointer"
            >
              <ListChecks
                className="h-3.5 w-3.5 text-accent-text"
                aria-hidden
              />
              Preflight Check
            </button>
          )}
          <p className="font-mono text-[10px] text-text-tertiary">
            {isElectron ? "AES-256-GCM · Local Keychain" : "Browser Dev Mode"}
          </p>
        </div>
      </aside>

      {/* Full-Height Independent Scrollable Content Pane */}
      <div className="h-full min-h-0 min-w-0 flex-1 overflow-y-auto custom-scrollbar">
        <div className="mx-auto w-full max-w-2xl space-y-4 px-6 py-5 sm:px-8 sm:py-6">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive-muted px-3.5 py-2.5 text-xs text-destructive"
            >
              {error}
            </div>
          )}
          {info && (
            <div
              role="status"
              className="rounded-lg border border-border-default bg-surface-elevated px-3.5 py-2.5 text-xs text-text-primary"
            >
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                {info}
              </span>
            </div>
          )}

          {activeSection === "llm" && (
            <LlmSettingsSection
              status={status}
              onStatusChange={setStatus}
              onError={setError}
              onInfo={setInfo}
            />
          )}

          {activeSection === "stt" && (
            <SttSettingsSection
              status={status}
              onStatusChange={setStatus}
              onError={setError}
              onInfo={setInfo}
            />
          )}

          {activeSection === "prompts" && (
            <PromptsSettingsSection onError={setError} onInfo={setInfo} />
          )}

          {activeSection === "shortcuts" && (
            <ShortcutsSettingsSection
              isElectron={isElectron}
              onError={setError}
              onInfo={setInfo}
            />
          )}

          {activeSection === "privacy" && (
            <PrivacySettingsSection
              status={status}
              isElectron={isElectron}
              termsAccepted={termsAccepted}
              onOpenTerms={() => setTermsOpen(true)}
              onCleared={refreshStatus}
              onError={setError}
              onInfo={setInfo}
            />
          )}

          {activeSection === "updates" && (
            <UpdatesSettingsSection
              isElectron={isElectron}
              onError={setError}
              onInfo={setInfo}
            />
          )}

          {activeSection === "help" && (
            <HelpSupportSection
              status={status}
              isElectron={isElectron}
              onNavigateSection={selectSection}
              onError={setError}
              onInfo={setInfo}
            />
          )}
        </div>
      </div>
    </div>
  );
}
