"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState, useCallback, useRef } from "react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { Button } from "@/components/ui/button";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { useDialogFocusRestore } from "@/components/ui/modal";
import { cn } from "@/lib/utils";
import {
  ShieldCheck,
  MonitorSmartphone,
  ExternalLink,
  Sparkles,
  RefreshCw,
  X,
  CheckCircle2,
  RotateCcw,
} from "lucide-react";
import { useAppBackdrop } from "@/components/AppBackdropContext";
import { BottomRightOverlayPortal } from "@/components/shell/BottomRightOverlayStack";
import { useTab } from "@/components/TabContext";
import { useDismissOnEscape } from "@/hooks/useDismissOnEscape";
import {
  detectPreflightPlatform,
  getOsAudioGuidance,
  type PreflightPlatform,
} from "@/lib/preflight";

const LS_DISMISSED_KEY = "screen-onboard-dismissed-v1";
export const SCREEN_RECORDING_OPEN_SETUP_EVENT = "screen-recording:open-setup";

type Status =
  | "not-determined"
  | "granted"
  | "denied"
  | "restricted"
  | "unknown";

const SCREEN_RECORDING_STATUS_LABELS: Record<Status, string> = {
  "not-determined": "Not yet allowed",
  granted: "Allowed",
  denied: "Permission denied",
  restricted: "Restricted by system policy",
  unknown: "Unable to check status",
};

const COMPACT_CHIP_TOOLTIP =
  "Screen Recording is only for system audio — open Settings to enable. Ask AI and mic still work without it.";

export function ScreenRecordingOnboard({
  suppressed = false,
  suppressPassive = false,
}: {
  suppressed?: boolean;
  suppressPassive?: boolean;
} = {}) {
  const { compactMode } = useTab();
  const { isElectron } = useAppBackdrop();
  const announce = useLiveAnnouncement();
  const [platform, setPlatform] = useState<PreflightPlatform>("web");
  const isMac = platform === "darwin";
  const [status, setStatus] = useState<Status | null>(null);
  const prevStatusRef = useRef<Status | null>(null);
  const [dismissedModal, setDismissedModal] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [reminderHidden, setReminderHidden] = useState(false);
  const [justGranted, setJustGranted] = useState(false);
  const [showRelaunchHint, setShowRelaunchHint] = useState(false);
  const enableClickedAtRef = useRef<number | null>(null);
  const permissionTrackedRef = useRef(false);
  const { onOpenAutoFocus, onCloseAutoFocus } = useDialogFocusRestore();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const api = window.electronAPI;
    if (!api) return;
    setPlatform(detectPreflightPlatform());

    try {
      const dismissed = localStorage.getItem(LS_DISMISSED_KEY) === "1";
      setDismissedModal(dismissed);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!isElectron || !isMac) return;
    const api = window.electronAPI;
    if (!api) return;

    let cancelled = false;
    let granted = false;
    let grantedTimer: ReturnType<typeof setTimeout> | null = null;

    const check = async () => {
      try {
        const next = await api.screen.getAccess();
        if (cancelled) return;
        if (!permissionTrackedRef.current) {
          permissionTrackedRef.current = true;
          trackAnalyticsEvent("screen_recording_permission", { status: next });
        }
        const prev = prevStatusRef.current;
        prevStatusRef.current = next;
        setStatus(next);

        if (next === "granted") {
          granted = true;
          if (prev && prev !== "granted") {
            trackAnalyticsEvent("screen_recording_permission_granted");
            setJustGranted(true);
            announce("Screen Recording enabled — you're all set");
            setShowRelaunchHint(false);
            if (grantedTimer !== null) clearTimeout(grantedTimer);
            grantedTimer = setTimeout(() => {
              grantedTimer = null;
              setJustGranted(false);
            }, 2200);
          }
          return;
        }
        // macOS often caches TCC state until the process relaunches. If
        // the user clicked Enable more than 8s ago and we still aren't
        // seeing granted, surface the relaunch CTA.
        if (
          enableClickedAtRef.current &&
          Date.now() - enableClickedAtRef.current > 8000
        ) {
          setShowRelaunchHint(true);
        }
      } catch {
        /* ignore */
      }
    };

    // Progressive backoff: check frequently right after the user clicks
    // Enable, stop once granted, and pause while the window is hidden.
    const delays = [1200, 1200, 1200, 4000, 4000, 15000];
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = () => {
      if (cancelled || granted) return;
      timer = setTimeout(async () => {
        if (!document.hidden) {
          await check();
        }
        attempt = Math.min(attempt + 1, delays.length - 1);
        tick();
      }, delays[attempt]);
    };

    void check().then(() => {
      tick();
    });

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      if (grantedTimer !== null) clearTimeout(grantedTimer);
    };
  }, [announce, isElectron, isMac]);

  const handleEnable = useCallback(async () => {
    const api = window.electronAPI;
    if (!api) return;
    enableClickedAtRef.current = Date.now();
    // Triggers the native prompt the first time, otherwise no-op, then
    // opens System Settings so the user can toggle / confirm.
    await api.screen.triggerPrompt();
    await api.screen.openSettings();
  }, []);

  const handleRelaunch = useCallback(async () => {
    const api = window.electronAPI;
    if (!api) return;
    try {
      await api.appRelaunch();
    } catch {
      /* ignore */
    }
  }, []);

  const dismiss = useCallback(() => {
    setManualOpen(false);
    setDismissedModal(true);
    try {
      localStorage.setItem(LS_DISMISSED_KEY, "1");
    } catch {
      /* ignore */
    }
  }, []);

  const dismissReminderForSession = useCallback(() => {
    setReminderHidden(true);
    dismiss();
  }, [dismiss]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOpenSetup = () => {
      setManualOpen(true);
      setReminderHidden(false);
      setDismissedModal(false);
      const api = window.electronAPI;
      if (api && detectPreflightPlatform() === "darwin") {
        void api.screen
          .getAccess()
          .then((next) => {
            prevStatusRef.current = next;
            setStatus(next);
          })
          .catch(() => {
            /* ignore */
          });
      }
    };
    window.addEventListener(SCREEN_RECORDING_OPEN_SETUP_EVENT, handleOpenSetup);
    return () =>
      window.removeEventListener(
        SCREEN_RECORDING_OPEN_SETUP_EVENT,
        handleOpenSetup,
      );
  }, []);

  const passiveAllowed = !suppressPassive;
  const isNonMacGuidanceVisible =
    isElectron &&
    !suppressed &&
    (passiveAllowed || manualOpen) &&
    !isMac &&
    !dismissedModal &&
    !compactMode;
  const isJustGrantedToastVisible =
    isElectron &&
    !suppressed &&
    passiveAllowed &&
    !manualOpen &&
    isMac &&
    status === "granted" &&
    justGranted;
  const isMacNeedsActionPassive =
    isElectron &&
    !suppressed &&
    passiveAllowed &&
    !manualOpen &&
    isMac &&
    status !== null &&
    status !== "granted";
  const isMacCompactChipVisible =
    isMacNeedsActionPassive && compactMode && !reminderHidden;
  const isMacReminderPillVisible =
    isMacNeedsActionPassive &&
    !compactMode &&
    dismissedModal &&
    !reminderHidden;

  const handleDismissOverlayOnEscape = useCallback(() => {
    if (isNonMacGuidanceVisible) {
      dismiss();
      return;
    }
    if (isJustGrantedToastVisible) {
      setJustGranted(false);
      return;
    }
    if (isMacCompactChipVisible || isMacReminderPillVisible) {
      dismissReminderForSession();
    }
  }, [
    dismiss,
    dismissReminderForSession,
    isJustGrantedToastVisible,
    isMacCompactChipVisible,
    isMacReminderPillVisible,
    isNonMacGuidanceVisible,
  ]);

  useDismissOnEscape(
    isNonMacGuidanceVisible ||
      isJustGrantedToastVisible ||
      isMacCompactChipVisible ||
      isMacReminderPillVisible,
    handleDismissOverlayOnEscape,
  );
  // Hide Electron-only OS onboarding in browser dev mode or while Preflight Drawer is open.
  if (!isElectron || suppressed) return null;

  // Cross-platform OS audio setup guidance for Windows (WASAPI) and Linux (PipeWire/PulseAudio).
  if (!isMac) {
    if ((!passiveAllowed && !manualOpen) || dismissedModal || compactMode) {
      return null;
    }
    const guidance = getOsAudioGuidance(platform, true);
    return (
      <div
        className="fixed bottom-4 right-4 z-[65] w-full max-w-sm animate-fade-in-scale"
        role="region"
        aria-label={guidance.title}
      >
        <div className="rounded-xl border border-border-default bg-surface-elevated/95 p-4 shadow-xl backdrop-blur-md">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-accent-muted">
                <ShieldCheck
                  className="h-3.5 w-3.5 text-accent-text"
                  aria-hidden="true"
                />
              </div>
              <div>
                <h2 className="text-xs font-semibold text-text-primary">
                  {guidance.title}
                </h2>
                <p className="text-[11px] text-text-secondary">
                  {guidance.captureMethodLabel}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={dismiss}
              aria-label="Dismiss OS audio guidance"
              className="rounded p-1 text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <ul className="mt-2.5 space-y-1.5 text-[11px] text-text-secondary">
            {guidance.steps.map((step, i) => (
              <li key={i} className="leading-snug">
                <span className="font-medium text-text-primary">
                  {step.title}:
                </span>{" "}
                {step.body}
              </li>
            ))}
          </ul>

          <div className="mt-3 flex items-center justify-end gap-2">
            {guidance.settingsButtonLabel && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void window.electronAPI?.screen.openSettings()}
                className="h-7 gap-1 px-2.5 text-[11px]"
              >
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                {guidance.settingsButtonLabel}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={dismiss}
              className="h-7 px-2.5 text-[11px]"
            >
              Got it
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (status === null) return null;

  if (status === "granted") {
    if (manualOpen) {
      return (
        <Dialog.Root
          open={true}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setManualOpen(false);
            }
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay
              data-clickable
              className="fixed inset-0 z-[90] flex items-center justify-center bg-surface-base/80 p-4 backdrop-blur-sm animate-fade-in-scale"
            >
              <Dialog.Content
                data-clickable
                onOpenAutoFocus={onOpenAutoFocus}
                onCloseAutoFocus={onCloseAutoFocus}
                className="relative w-full max-w-md rounded-xl border border-border-default bg-surface-raised p-6 shadow-2xl focus:outline-none"
              >
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-accent/25 bg-accent-muted">
                      <CheckCircle2
                        className="h-5 w-5 text-accent-text"
                        aria-hidden="true"
                      />
                    </div>
                    <div>
                      <Dialog.Title className="text-base font-semibold leading-tight text-text-primary">
                        Screen Recording is enabled
                      </Dialog.Title>
                      <p className="mt-0.5 text-[11px] text-text-secondary">
                        System audio capture and local stealth previews are
                        ready
                      </p>
                    </div>
                  </div>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="Close"
                      className="ml-auto -mr-1.5 -mt-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </Dialog.Close>
                </div>

                <Dialog.Description asChild>
                  <p className="mb-5 text-sm leading-relaxed text-text-secondary">
                    macOS Screen Recording permission is already granted for
                    this app. You can capture interviewer system audio and run
                    local stealth verification previews without any extra setup.
                  </p>
                </Dialog.Description>

                <div
                  role="status"
                  aria-live="polite"
                  className="mb-5 flex items-center gap-2 rounded-lg border border-accent/25 bg-accent-muted/40 px-3 py-2 text-xs text-text-secondary"
                >
                  <StatusDot status="granted" />
                  <span>
                    Current status:{" "}
                    <span className="font-medium text-accent-text">
                      {SCREEN_RECORDING_STATUS_LABELS.granted}
                    </span>
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    onClick={() => setManualOpen(false)}
                    className="h-10 flex-1 rounded-lg text-sm font-medium"
                    variant="default"
                  >
                    Done
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      void window.electronAPI?.screen.openSettings()
                    }
                    className="h-10 px-3.5 text-xs"
                  >
                    <ExternalLink
                      className="mr-1.5 h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                    System Settings
                  </Button>
                </div>
              </Dialog.Content>
            </Dialog.Overlay>
          </Dialog.Portal>
        </Dialog.Root>
      );
    }

    if (justGranted && passiveAllowed) {
      return (
        <div className="fixed top-14 left-1/2 -translate-x-1/2 z-[100] animate-fade-in-scale">
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 px-4 py-2.5 rounded-full bg-accent-muted border border-accent/35 backdrop-blur-md shadow-lg text-accent-text text-xs font-medium"
          >
            <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
            Screen Recording enabled — you&apos;re all set
          </div>
        </div>
      );
    }

    return null;
  }

  if (!manualOpen && !passiveAllowed) {
    return null;
  }

  if (compactMode && !manualOpen) {
    if (reminderHidden) return null;
    return (
      <BottomRightOverlayPortal>
        <CompactScreenAccessChip
          status={status}
          showRelaunchHint={showRelaunchHint}
          onEnable={() => void handleEnable()}
          onDismiss={dismissReminderForSession}
          onRelaunch={() => void handleRelaunch()}
        />
      </BottomRightOverlayPortal>
    );
  }

  return (
    <>
      <Dialog.Root
        open={manualOpen || !dismissedModal}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            dismiss();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay
            data-clickable
            className="fixed inset-0 z-[90] flex items-center justify-center bg-surface-base/80 p-4 backdrop-blur-sm animate-fade-in-scale"
          >
            <Dialog.Content
              data-clickable
              onOpenAutoFocus={onOpenAutoFocus}
              onCloseAutoFocus={onCloseAutoFocus}
              className="relative w-full max-w-lg rounded-xl border border-border-default bg-surface-raised p-6 shadow-2xl focus:outline-none"
            >
              <div className="mb-5 flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-accent-muted flex items-center justify-center border border-accent/25">
                    <ShieldCheck
                      className="w-5 h-5 text-accent-text"
                      aria-hidden="true"
                    />
                  </div>
                  <div>
                    <Dialog.Title className="text-base font-semibold text-text-primary leading-tight">
                      Enable system audio capture
                    </Dialog.Title>
                    <p className="text-[11px] text-text-secondary mt-0.5">
                      One-time setup • stays invisible on screen share
                    </p>
                  </div>
                </div>
                <Dialog.Close asChild>
                  <button
                    type="button"
                    aria-label="Close"
                    className="ml-auto -mr-1.5 -mt-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </Dialog.Close>
              </div>

              <Dialog.Description asChild>
                <p className="text-sm text-text-secondary leading-relaxed mb-5">
                  To hear the interviewer&apos;s voice from your speakers, macOS
                  needs you to grant{" "}
                  <span className="text-text-primary font-medium">
                    Screen Recording
                  </span>{" "}
                  permission. We only use it to tap system audio — we never
                  upload or view your screen.
                </p>
              </Dialog.Description>

              <ol className="space-y-2.5 mb-6">
                {[
                  {
                    icon: Sparkles,
                    title: "Click Enable below",
                    body: "We open System Settings directly to the right page.",
                  },
                  {
                    icon: MonitorSmartphone,
                    title: "Toggle the switch next to this app",
                    body: "macOS may ask to quit & reopen — say yes.",
                  },
                  {
                    icon: RefreshCw,
                    title: "Come back here",
                    body: "This window auto-detects access and disappears.",
                  },
                ].map((step, i) => {
                  const Icon = step.icon;
                  return (
                    <li
                      key={i}
                      className="flex items-start gap-3 px-3 py-2.5 rounded-xl bg-surface-inset/70 border border-border-subtle"
                    >
                      <div className="shrink-0 w-7 h-7 rounded-lg bg-accent-muted border border-accent/20 flex items-center justify-center text-accent-text text-[11px] font-semibold">
                        {i + 1}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-sm font-medium text-text-primary">
                          <Icon
                            className="w-3.5 h-3.5 text-text-secondary"
                            aria-hidden="true"
                          />
                          {step.title}
                        </div>
                        <p className="text-xs text-text-secondary mt-0.5 leading-snug">
                          {step.body}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  onClick={handleEnable}
                  className="flex-1 h-11 font-medium text-sm rounded-lg"
                  variant="default"
                >
                  <ExternalLink
                    className="w-3.5 h-3.5 mr-1.5"
                    aria-hidden="true"
                  />
                  Enable Screen Recording
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={dismiss}
                  className="h-11 px-4 text-sm"
                >
                  Later
                </Button>
              </div>

              {showRelaunchHint && (
                <div className="mt-4 p-3 rounded-xl bg-info/10 border border-info/25 animate-fade-in-scale">
                  <p className="text-xs text-text-secondary leading-relaxed">
                    <span className="font-medium text-info">
                      Already toggled it on?
                    </span>{" "}
                    macOS needs the app to relaunch to pick up the new
                    permission.
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleRelaunch}
                    className="mt-2.5 h-9 px-3 border-info/30 bg-info/15 text-info hover:bg-info/25 text-xs rounded-lg"
                  >
                    <RotateCcw className="w-3 h-3 mr-1.5" aria-hidden="true" />
                    Relaunch app
                  </Button>
                </div>
              )}

              <div
                role="status"
                aria-live="polite"
                className="mt-4 flex items-center gap-2 text-xs text-text-secondary"
              >
                <StatusDot status={status} />
                <span>
                  Current status:{" "}
                  <span className="font-medium text-text-primary">
                    {SCREEN_RECORDING_STATUS_LABELS[status]}
                  </span>
                </span>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>

      {passiveAllowed && dismissedModal && !reminderHidden && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[80] animate-fade-in-scale">
          <div
            data-clickable
            className="flex items-center gap-2 rounded-full border border-border-default bg-surface-elevated/90 py-1.5 pl-3.5 pr-2 text-xs text-text-primary shadow-[0_8px_24px_rgba(0,0,0,0.4)] backdrop-blur-md"
          >
            <button
              type="button"
              onClick={() => setDismissedModal(false)}
              className="flex cursor-pointer items-center gap-2 text-text-primary transition-colors hover:text-accent-text"
            >
              <ShieldCheck
                className="h-3.5 w-3.5 shrink-0 text-accent-text"
                aria-hidden="true"
              />
              <span>Screen Recording not enabled — click to fix</span>
            </button>
            <div
              className="mx-0.5 h-4 w-px bg-border-default"
              aria-hidden="true"
            />
            <button
              type="button"
              onClick={dismissReminderForSession}
              aria-label="Dismiss reminder"
              title="Dismiss reminder"
              className="cursor-pointer rounded-full p-1 text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-primary"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function CompactScreenAccessChip({
  status,
  showRelaunchHint,
  onEnable,
  onDismiss,
  onRelaunch,
}: {
  status: Status;
  showRelaunchHint: boolean;
  onEnable: () => void;
  onDismiss: () => void;
  onRelaunch: () => void;
}) {
  const denied = status === "denied" || status === "restricted";
  const chipTone = denied
    ? "bg-destructive-muted border-destructive/30 text-destructive hover:bg-destructive/20"
    : "bg-info/10 border-info/30 text-info hover:bg-info/15";

  const tooltip = showRelaunchHint
    ? `${COMPACT_CHIP_TOOLTIP} Already toggled on? Relaunch the app after granting access.`
    : COMPACT_CHIP_TOOLTIP;

  return (
    <div
      data-clickable
      className="pointer-events-auto order-3 flex max-w-[min(100vw-1rem,20rem)] items-center gap-0.5 animate-fade-in-scale"
    >
      <button
        type="button"
        onClick={onEnable}
        title={tooltip}
        className={cn(
          "flex min-w-0 items-center gap-1.5 rounded-full border py-1 pl-2 pr-2.5 text-[10px] font-medium backdrop-blur-md shadow-lg transition-colors",
          chipTone,
        )}
      >
        <StatusDot status={status} />
        <ShieldCheck className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span className="truncate">Screen access</span>
        <span className="sr-only">
          ({SCREEN_RECORDING_STATUS_LABELS[status]})
        </span>
      </button>
      {showRelaunchHint && (
        <button
          type="button"
          onClick={onRelaunch}
          title="Relaunch app to pick up Screen Recording permission"
          aria-label="Relaunch app"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-info/30 bg-info/10 text-info backdrop-blur-md shadow-lg transition-colors hover:bg-info/15"
        >
          <RotateCcw className="w-3 h-3" aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Hide screen access reminder"
        title="Hide reminder"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border-default bg-surface-elevated/80 text-text-secondary backdrop-blur-md shadow-lg transition-colors hover:text-text-primary hover:bg-surface-overlay"
      >
        <X className="w-3 h-3" aria-hidden="true" />
      </button>
    </div>
  );
}

function StatusDot({
  status,
  className,
}: {
  status: Status;
  className?: string;
}) {
  const color =
    status === "granted"
      ? "bg-accent"
      : status === "denied" || status === "restricted"
        ? "bg-destructive"
        : "bg-info";
  return (
    <span
      className={cn(
        "inline-block w-1.5 h-1.5 rounded-full shrink-0",
        color,
        className,
      )}
      aria-hidden="true"
    />
  );
}
