"use client";

import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Cpu,
  Download,
  Keyboard,
  LifeBuoy,
  ListChecks,
  Lock,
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
import { UsageSettingsSection } from "@/components/settings/UsageSettingsSection";
import {
  ResponsiveSplitView,
  type SplitViewPane,
} from "@/components/shell/ResponsiveSplitView";
import { Button } from "@/components/ui/button";
import {
  StatusIndicator,
  type StatusIndicatorVariant,
} from "@/components/ui/status-indicator";
import type { UpdaterStatusPayload } from "@/electron";
import { useClientReady } from "@/hooks/useClientReady";
import { type ByokStatus, getByokStatus, isByokReady } from "@/lib/byok-local";
import { cn } from "@/lib/utils";

interface SettingsPanelProps {
  onBack?: () => void;
  initialSection?: SettingsSection;
  onOpenPreflight?: () => void;
}

export function getSettingsUpdateStatus(
  updaterStateType: UpdaterStatusPayload["type"] | null,
): { variant: StatusIndicatorVariant; label: string } | undefined {
  if (updaterStateType === "downloaded") {
    return { variant: "downloaded", label: "Update ready to install" };
  }
  if (updaterStateType === "downloading") {
    return { variant: "updating", label: "Downloading update" };
  }
  if (updaterStateType === "available") {
    return { variant: "updating", label: "Update available" };
  }
  return undefined;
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
  const [activePane, setActivePane] = useState<SplitViewPane>("secondary");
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
      setActivePane("secondary");
    }
  }, [initialSection]);

  if (!ready) return null;

  const byokReady = isByokReady(status);
  const llmConfigured = Boolean(status?.openai);
  const sttConfigured =
    status?.sttProvider === "deepgram"
      ? Boolean(status.deepgram)
      : Boolean(status?.openaiStt?.effectiveKeyConfigured);
  const sttAutoReadyWithLlmKey =
    status?.sttProvider !== "deepgram" &&
    (status?.openaiStt?.useLlmKey ?? true);

  const navSections: Array<{
    id: SettingsSection;
    label: string;
    icon: typeof Cpu;
    status?: {
      variant: StatusIndicatorVariant;
      label: string;
    };
  }> = [
    {
      id: "llm",
      label: "AI Provider",
      icon: Cpu,
      status: llmConfigured
        ? { variant: "ready", label: "Ready" }
        : { variant: "missing", label: "Setup required" },
    },
    {
      id: "stt",
      label: "Speech-to-Text",
      icon: Mic,
      status: sttConfigured
        ? { variant: "ready", label: "Ready" }
        : { variant: "missing", label: "Setup required" },
    },
    { id: "prompts", label: "System Prompts", icon: Sparkles },
    { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
    { id: "usage", label: "Usage & Spend", icon: BarChart3 },
    { id: "privacy", label: "Privacy & Data", icon: ShieldCheck },
    {
      id: "updates",
      label: "App & Updates",
      icon: Download,
      status: getSettingsUpdateStatus(updaterStateType),
    },
    { id: "help", label: "Help & Support", icon: LifeBuoy },
  ];

  const selectSection = (section: SettingsSection) => {
    setActiveSection(section);
    setActivePane("secondary");
    setError(null);
    setInfo(null);
  };

  const activeSectionLabel = navSections.find(
    (s) => s.id === activeSection,
  )?.label;

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col bg-surface-base text-text-primary md:h-full md:overflow-hidden">
      <TermsPrivacyModal
        isOpen={termsOpen}
        onClose={() => setTermsOpen(false)}
      />

      <ResponsiveSplitView
        mode="master-detail"
        activePane={activePane}
        onActivePaneChange={setActivePane}
        primaryAriaLabel="Settings sections"
        backLabel="Back to settings"
        detailTitle={activeSectionLabel}
        primaryClassName="border-border-default bg-surface-raised md:w-[224px] md:border-r"
        primaryPane={
          <>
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
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border-default bg-surface-elevated px-2 py-0.5 font-mono text-[10px] text-text-secondary">
                  <StatusIndicator
                    variant={byokReady ? "ready" : "missing"}
                    size="xs"
                    decorative
                  />
                  {byokReady ? "Ready" : "Setup"}
                </span>
              </div>
            </div>

            <nav
              aria-label="Settings navigation"
              className="flex-1 space-y-0.5 overflow-y-auto p-2.5 custom-scrollbar"
            >
              {navSections.map((section) => {
                const Icon = section.icon;
                const selected = activeSection === section.id;
                return (
                  <button
                    key={section.id}
                    type="button"
                    aria-current={selected ? "page" : undefined}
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
                        aria-hidden="true"
                      />
                      <span className="truncate">{section.label}</span>
                    </span>
                    {section.status && (
                      <StatusIndicator
                        variant={section.status.variant}
                        label={section.status.label}
                        size="sm"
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
              <p className="flex items-center gap-1.5 text-[11px] text-text-tertiary">
                <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>
                  {isElectron
                    ? "Encrypted on this device"
                    : "Browser preview storage"}
                </span>
              </p>
            </div>
          </>
        }
        secondaryPane={
          <div
            tabIndex={0}
            role="region"
            aria-label={
              activeSectionLabel
                ? `${activeSectionLabel} settings`
                : "Settings content"
            }
            className="min-h-0 min-w-0 flex-1 overflow-y-auto custom-scrollbar focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:h-full"
          >
            <div
              className={cn(
                "mx-auto w-full space-y-4 px-4 pt-4 pb-44 sm:px-6 sm:pt-5 md:px-8 md:pt-6",
                activeSection === "usage" ? "max-w-4xl" : "max-w-2xl",
              )}
            >
              {status !== null && !byokReady && (
                <section
                  aria-labelledby="quick-setup-heading"
                  className="rounded-xl border border-accent/30 bg-surface-raised p-4 sm:p-5"
                >
                  <h2
                    id="quick-setup-heading"
                    className="text-sm font-semibold text-text-primary"
                  >
                    Quick setup
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                    {!llmConfigured
                      ? sttAutoReadyWithLlmKey
                        ? "Add your AI provider key to unlock the interview workspace. OpenAI Speech-to-Text reuses this key automatically."
                        : "Add your AI provider key and configure Speech-to-Text to unlock the interview workspace."
                      : "Configure Speech-to-Text to unlock the interview workspace."}
                  </p>

                  <div className="mt-3.5 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border-subtle pt-3">
                    <button
                      type="button"
                      onClick={() => selectSection("llm")}
                      className={cn(
                        "inline-flex items-center gap-1.5 font-mono text-[11px] transition-colors cursor-pointer hover:text-text-primary",
                        llmConfigured ? "text-accent-text" : "text-warning",
                      )}
                    >
                      {llmConfigured ? (
                        <CheckCircle2
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden
                        />
                      ) : (
                        <span
                          aria-hidden
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
                        />
                      )}
                      <span>1. AI Provider</span>
                      <span className="font-sans text-text-tertiary">
                        ({llmConfigured ? "ready" : "pending"})
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => selectSection("stt")}
                      className={cn(
                        "inline-flex items-center gap-1.5 font-mono text-[11px] transition-colors cursor-pointer hover:text-text-primary",
                        sttConfigured
                          ? "text-accent-text"
                          : sttAutoReadyWithLlmKey
                            ? "text-text-secondary"
                            : "text-warning",
                      )}
                    >
                      {sttConfigured ? (
                        <CheckCircle2
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden
                        />
                      ) : sttAutoReadyWithLlmKey ? (
                        <Sparkles
                          className="h-3.5 w-3.5 shrink-0 text-accent-text"
                          aria-hidden
                        />
                      ) : (
                        <span
                          aria-hidden
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
                        />
                      )}
                      <span>2. Speech-to-Text</span>
                      <span className="font-sans text-text-tertiary">
                        (
                        {sttConfigured
                          ? "ready"
                          : sttAutoReadyWithLlmKey
                            ? "auto-ready with AI key"
                            : "pending"}
                        )
                      </span>
                    </button>
                  </div>
                </section>
              )}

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
                  className={cn(
                    "rounded-xl border px-4 py-3 text-xs text-text-primary",
                    byokReady && onBack
                      ? "flex flex-wrap items-center justify-between gap-3 border-accent/30 bg-surface-raised"
                      : "border-border-default bg-surface-elevated",
                  )}
                >
                  <span className="inline-flex items-center gap-2 font-medium">
                    {byokReady ? (
                      <CheckCircle2
                        className="h-4 w-4 shrink-0 text-accent-text"
                        aria-hidden
                      />
                    ) : (
                      <span
                        aria-hidden
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                      />
                    )}
                    <span>{info}</span>
                  </span>
                  {byokReady && onBack && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={onBack}
                      className="shrink-0 gap-1.5 cursor-pointer"
                    >
                      Start interview workspace
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  )}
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

              {activeSection === "usage" && (
                <UsageSettingsSection status={status} />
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
        }
      />
    </div>
  );
}
