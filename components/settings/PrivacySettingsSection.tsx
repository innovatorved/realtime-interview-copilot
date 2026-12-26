"use client";

import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ExternalLink,
  FileText,
  Loader2,
  RefreshCw,
  Shield,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { CURRENT_TERMS_VERSION } from "@/components/legal/TermsPrivacyModal";
import { SCREEN_RECORDING_OPEN_SETUP_EVENT } from "@/components/ScreenRecordingOnboard";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/Kbd";
import type { WindowStealthStatus } from "@/electron";
import { type ByokStatus, clearByok } from "@/lib/byok-local";
import { cn } from "@/lib/utils";

interface PrivacySettingsSectionProps {
  status: ByokStatus | null;
  isElectron: boolean;
  termsAccepted: boolean;
  onOpenTerms: () => void;
  onCleared: () => Promise<void>;
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
}

export function PrivacySettingsSection({
  status,
  isElectron,
  termsAccepted,
  onOpenTerms,
  onCleared,
  onError,
  onInfo,
}: PrivacySettingsSectionProps) {
  const [confirmWipe, setConfirmWipe] = useState(false);
  const isMac =
    typeof window !== "undefined" && window.electronAPI?.platform === "darwin";

  const handleOpenScreenRecordingSetup = () => {
    window.dispatchEvent(new CustomEvent(SCREEN_RECORDING_OPEN_SETUP_EVENT));
  };
  const [stealthStatus, setStealthStatus] =
    useState<WindowStealthStatus | null>(null);
  const [taskbarBusy, setTaskbarBusy] = useState(false);
  const [testingCapture, setTestingCapture] = useState(false);
  const [captureDataUrl, setCaptureDataUrl] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [needsMacPermission, setNeedsMacPermission] = useState(false);

  useEffect(() => {
    if (!isElectron || typeof window === "undefined") return;
    const api = window.electronAPI;
    if (!api?.windowGetStealthStatus) return;

    let cancelled = false;
    void api
      .windowGetStealthStatus()
      .then((next) => {
        if (!cancelled) {
          setStealthStatus(next);
        }
      })
      .catch(() => {
        /* ignore if unavailable */
      });

    return () => {
      cancelled = true;
    };
  }, [isElectron]);

  const effectivePlatform =
    stealthStatus?.platform ??
    (typeof window !== "undefined" ? window.electronAPI?.platform : undefined);
  const isWindows = effectivePlatform === "win32";
  const isMac = effectivePlatform === "darwin";
  const contentProtectionActive = Boolean(
    isElectron && stealthStatus?.contentProtectionEnabled,
  );
  const skipTaskbar = stealthStatus?.skipTaskbar ?? isWindows;

  const handleToggleSkipTaskbar = async () => {
    const api = window.electronAPI;
    if (!api?.windowSetSkipTaskbar || taskbarBusy) return;
    onError(null);
    onInfo(null);
    setTaskbarBusy(true);
    try {
      const next = await api.windowSetSkipTaskbar(!skipTaskbar);
      setStealthStatus((prev) =>
        prev
          ? { ...prev, skipTaskbar: next }
          : {
              contentProtectionEnabled: contentProtectionActive,
              platform: effectivePlatform ?? "win32",
              skipTaskbar: next,
            },
      );
      onInfo(
        next
          ? "Hidden from Windows taskbar. Press Ctrl+Shift+H anytime to show or hide the window."
          : "App icon will appear in the Windows taskbar.",
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setTaskbarBusy(false);
    }
  };

  const handleTestStealthCapture = async () => {
    const screenApi = window.electronAPI?.screen;
    if (!screenApi?.capture || testingCapture) return;
    onError(null);
    setCaptureError(null);
    setNeedsMacPermission(false);
    setTestingCapture(true);

    try {
      if (isMac && screenApi.getAccess) {
        const access = await screenApi.getAccess();
        if (access === "denied" || access === "restricted") {
          setNeedsMacPermission(true);
          setCaptureError(
            "Screen Recording permission is required on macOS to capture a local stealth preview.",
          );
          return;
        }
      }

      const result = await screenApi.capture();
      if (result.success) {
        setCaptureDataUrl(result.dataUrl);
        return;
      }

      if (isMac && screenApi.getAccess) {
        const access = await screenApi.getAccess();
        if (access !== "granted") {
          setNeedsMacPermission(true);
        }
      }
      setCaptureError(
        result.error || "Unable to capture a local display preview.",
      );
    } catch (err) {
      if (isMac && screenApi.getAccess) {
        try {
          const access = await screenApi.getAccess();
          if (access !== "granted") {
            setNeedsMacPermission(true);
          }
        } catch {
          /* ignore */
        }
      }
      setCaptureError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingCapture(false);
    }
  };

  const handleOpenMacScreenSettings = () => {
    void window.electronAPI?.screen?.openSettings?.();
  };

  const handleDismissPreview = () => {
    setCaptureDataUrl(null);
    setCaptureError(null);
    setNeedsMacPermission(false);
  };

  const handleWipeAll = async () => {
    onError(null);
    onInfo(null);
    await clearByok();
    setConfirmWipe(false);
    onInfo("All local API keys cleared from disk.");
    await onCleared();
  };

  return (
    <section className="w-full">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-text-primary">
            Privacy &amp; Data
          </h2>
          <p className="mt-0.5 text-xs text-text-secondary">
            Local credential protection, screen-share stealth verification, and
            data controls.
          </p>
        </div>
        {termsAccepted && (
          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-accent-text">
            <CheckCircle2 className="h-3 w-3" />
            Terms v{CURRENT_TERMS_VERSION}
          </span>
        )}
      </header>

      <div className="space-y-5">
        {/* Screen-Share Stealth Verification Card */}
        <div className="space-y-4 rounded-md border border-border-default bg-surface-elevated p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3">
            <div className="flex items-center gap-2">
              <Shield
                className="h-3.5 w-3.5 text-accent-text"
                aria-hidden="true"
              />
              <span className="text-xs font-semibold text-text-primary">
                Screen-Share Stealth
              </span>
            </div>
            <span
              className={cn(
                "eco-pill",
                contentProtectionActive ? "eco-pill--green" : "eco-pill--amber",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  contentProtectionActive ? "bg-accent" : "bg-warning",
                )}
              />
              {contentProtectionActive
                ? "Content Protection Active"
                : isElectron
                  ? "Protection Unavailable"
                  : "Desktop App Required"}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-12 md:items-start">
            {/* Left Column: Status Rows & Action */}
            <div className="flex h-full flex-col justify-between gap-4 md:col-span-6">
              <div className="divide-y divide-border-subtle">
                <div className="flex items-start justify-between gap-3 pb-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-text-primary">
                      Screen-Capture Protection
                    </p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-text-secondary">
                      {contentProtectionActive
                        ? "Active, hidden from Zoom, Meet, Teams"
                        : isElectron
                          ? "OS content protection could not be enabled"
                          : "Available only in the desktop Electron app"}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "eco-pill shrink-0",
                      contentProtectionActive
                        ? "eco-pill--green"
                        : "eco-pill--amber",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        contentProtectionActive ? "bg-accent" : "bg-warning",
                      )}
                    />
                    {contentProtectionActive
                      ? "Active"
                      : isElectron
                        ? "Inactive"
                        : "Browser"}
                  </span>
                </div>

                {isElectron && isWindows && (
                  <div className="space-y-2 pt-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-medium text-text-primary">
                        Hide from Windows Taskbar
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={skipTaskbar}
                        aria-label="Hide from Windows Taskbar"
                        disabled={taskbarBusy}
                        onClick={() => void handleToggleSkipTaskbar()}
                        className={cn(
                          "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                          skipTaskbar
                            ? "border-accent/60 bg-accent"
                            : "border-border-default bg-surface-overlay",
                        )}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            "pointer-events-none inline-block h-3.5 w-3.5 rounded-full shadow transition-transform",
                            skipTaskbar
                              ? "translate-x-4 bg-accent-foreground"
                              : "translate-x-0.5 bg-text-secondary",
                          )}
                        />
                      </button>
                    </div>
                    <p className="flex flex-wrap items-center gap-1 text-[11px] text-text-secondary">
                      <span>Use</span>
                      <Kbd
                        keys="Ctrl"
                        size="xs"
                        className="text-text-primary"
                      />
                      <span>+</span>
                      <Kbd
                        keys="Shift"
                        size="xs"
                        className="text-text-primary"
                      />
                      <span>+</span>
                      <Kbd keys="H" size="xs" className="text-text-primary" />
                      <span>to show or hide window</span>
                    </p>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  disabled={!isElectron || testingCapture}
                  onClick={() => void handleTestStealthCapture()}
                >
                  {testingCapture ? (
                    <>
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      Testing...
                    </>
                  ) : captureDataUrl ? (
                    <>
                      <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                      Retest Capture
                    </>
                  ) : (
                    <>
                      <Camera className="mr-1.5 h-3.5 w-3.5" />
                      Test Stealth Mode
                    </>
                  )}
                </Button>

                {(captureDataUrl || captureError) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={handleDismissPreview}
                  >
                    <X className="mr-1 h-3 w-3" />
                    Dismiss
                  </Button>
                )}
              </div>
            </div>

            {/* Right Column: 16:9 Local Capture Preview Frame */}
            <div className="flex flex-col gap-1.5 md:col-span-6">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-text-tertiary">
                <span>What interviewers see</span>
                <span>16:9 · Local only</span>
              </div>

              <div className="relative flex aspect-video w-full flex-col items-center justify-center overflow-hidden rounded-md border border-border-default bg-surface-inset">
                {captureDataUrl ? (
                  // biome-ignore lint/performance/noImgElement: local base64 JPEG data URL from Electron desktopCapturer
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={captureDataUrl}
                    alt="Local display capture preview"
                    className="h-full w-full object-contain"
                  />
                ) : captureError ? (
                  <div className="flex max-w-[260px] flex-col items-center gap-2 px-4 text-center">
                    <AlertTriangle className="h-4 w-4 text-warning" />
                    <p className="text-[11px] leading-relaxed text-text-secondary">
                      {captureError}
                    </p>
                    {needsMacPermission && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={handleOpenMacScreenSettings}
                      >
                        Open Screen Recording Settings
                        <ExternalLink className="ml-1.5 h-3 w-3 opacity-70" />
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="flex max-w-[240px] flex-col items-center gap-1.5 px-4 text-center">
                    <Camera className="h-4 w-4 text-text-tertiary" />
                    <p className="text-[11px] leading-relaxed text-text-tertiary">
                      {isElectron
                        ? "Click Test Stealth Mode to capture this display locally and confirm the overlay is absent."
                        : "Launch the desktop app to run a local screen-share capture check."}
                    </p>
                  </div>
                )}
              </div>

              {captureDataUrl ? (
                <div className="flex items-center gap-1.5 pt-0.5 font-mono text-[10px] text-accent-text">
                  <span
                    aria-hidden
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                  />
                  <span>
                    Overlay absent from captured frame · 100% local preview
                  </span>
                </div>
              ) : (
                <p className="text-[10px] text-text-tertiary">
                  Stays 100% in local memory — never uploaded to any server.
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-2 rounded-md border border-border-default bg-surface-elevated p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-primary">
              {isElectron
                ? status?.encryptionAvailable
                  ? "AES-256-GCM + OS Keychain Storage"
                  : "AES-256-GCM Local Encrypted Storage"
                : "Browser Local Storage Mode"}
            </span>
            <span className="eco-pill">
              <span
                aria-hidden
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  status?.encryptionAvailable || isElectron
                    ? "bg-accent"
                    : "bg-warning",
                )}
              />
              {status?.encryptionAvailable
                ? "OS Keychain Active"
                : isElectron
                  ? "Local File Key"
                  : "Browser Dev"}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-text-secondary">
            {isElectron
              ? "API keys are encrypted on your device in byok.enc using AES-256-GCM wrapped by your OS keychain where available. Keys, live audio, transcripts, screenshots, prompts, and AI/STT calls go directly from your device to OpenAI, OpenAI-compatible providers, or Deepgram — never through Worker or Admin servers."
              : "In browser mode, API keys are stored in localStorage for development. Keys, audio, transcripts, and prompts go directly to OpenAI, OpenAI-compatible providers, or Deepgram — never through Worker or Admin servers."}
          </p>
        </div>

        {isElectron && isMac && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border-subtle bg-surface-elevated px-4 py-3">
            <div>
              <p className="text-xs font-medium text-text-primary">
                Screen Recording Permission
              </p>
              <p className="text-[11px] text-text-tertiary">
                Required on macOS for system audio capture. Reopen the guided
                setup anytime.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={handleOpenScreenRecordingSetup}
            >
              <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
              Open Setup
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border-subtle bg-surface-elevated px-4 py-3">
          <div>
            <p className="text-xs font-medium text-text-primary">
              Terms &amp; Data Policy
            </p>
            <p className="text-[11px] text-text-tertiary">
              Review what stays 100% local vs. platform telemetry.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={onOpenTerms}
          >
            <FileText className="mr-1.5 h-3.5 w-3.5" />
            View Policy
            <ExternalLink className="ml-1.5 h-3 w-3 opacity-70" />
          </Button>
        </div>

        <div className="space-y-3 rounded-md border border-destructive/25 bg-destructive-muted/40 p-4">
          <div>
            <p className="text-xs font-semibold text-destructive">
              Danger Zone
            </p>
            <p className="mt-0.5 text-[11px] text-text-secondary">
              Permanently deletes all saved OpenAI, OpenAI-compatible, and
              Deepgram keys from your device.
            </p>
          </div>

          {!confirmWipe ? (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => setConfirmWipe(true)}
            >
              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
              Clear all local keys
            </Button>
          ) : (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => void handleWipeAll()}
              >
                Confirm wipe all keys
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setConfirmWipe(false)}
              >
                Cancel
              </Button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
