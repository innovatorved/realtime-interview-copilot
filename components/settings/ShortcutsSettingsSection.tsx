"use client";

import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Keyboard,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatAccessibleShortcut, Kbd, useIsMac } from "@/components/ui/Kbd";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type {
  CaptureDisplayPreference,
  GlobalShortcutAction,
  GlobalShortcutEntry,
  GlobalShortcutsStatus,
  ScreenDisplaysState,
} from "@/electron";
import {
  acceleratorToKbdKeys,
  captureShortcutFromKeyEvent,
} from "@/lib/shortcut-recorder";
import { cn } from "@/lib/utils";

interface ShortcutsSettingsSectionProps {
  isElectron: boolean;
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
}

interface InAppShortcutItem {
  id: string;
  label: string;
  description: string;
  combos: string[][];
}

export const IN_APP_SHORTCUTS: InAppShortcutItem[] = [
  {
    id: "tabs",
    label: "Switch Workspace Tabs",
    description:
      "Jump between Copilot, Ask AI, Notes, and Settings in full mode.",
    combos: [
      ["Alt", "C"],
      ["Alt", "A"],
      ["Alt", "N"],
      ["Alt", "S"],
    ],
  },
  {
    id: "answer",
    label: "Answer Latest Question",
    description: "Generate an answer from the live transcript while focused.",
    combos: [["↵"], ["Mod", "↵"]],
  },
  {
    id: "ptt",
    label: "Push-to-Talk Mic (Ask AI)",
    description: "Hold Ctrl+Space to dictate a question; release to auto-send.",
    combos: [["Ctrl", "Space"]],
  },
  {
    id: "focus-ask",
    label: "Focus Ask AI Input",
    description: "Move keyboard focus directly to the Ask AI question input.",
    combos: [["Mod", "K"]],
  },
  {
    id: "compact-ask",
    label: "Toggle Ask Drawer (Compact)",
    description: "Show or hide the Ask AI input drawer in compact mode.",
    combos: [["Alt", "A"]],
  },
  {
    id: "new-chat",
    label: "New Ask AI Chat",
    description: "Clear the current Ask AI conversation and start fresh.",
    combos: [["Mod", "Shift", "N"]],
  },
  {
    id: "exit-compact",
    label: "Exit Compact Mode",
    description: "Return to the full workspace layout from compact mode.",
    combos: [["Alt", "Shift", "F"]],
  },
  {
    id: "cancel",
    label: "Stop / Cancel / Close",
    description:
      "Abort streaming, cancel mic dictation, or dismiss open drawers.",
    combos: [["Esc"]],
  },
];

const NEW_SHORTCUT_ACTIONS = new Set<GlobalShortcutAction>([
  "solve-ask",
  "clear-ask-screenshots",
]);
export function ShortcutsSettingsSection({
  isElectron,
  onError,
  onInfo,
}: ShortcutsSettingsSectionProps) {
  const [status, setStatus] = useState<GlobalShortcutsStatus | null>(null);
  const [displaysState, setDisplaysState] =
    useState<ScreenDisplaysState | null>(null);
  const [savingDisplay, setSavingDisplay] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recordingAction, setRecordingAction] =
    useState<GlobalShortcutAction | null>(null);
  const [capturedAccelerator, setCapturedAccelerator] = useState<string | null>(
    null,
  );
  const [previewKeys, setPreviewKeys] = useState<string[] | null>(null);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [savingAction, setSavingAction] = useState<GlobalShortcutAction | null>(
    null,
  );

  const capturePillRef = useRef<HTMLDivElement | null>(null);
  const recordingActiveRef = useRef(false);

  const isMac = useIsMac();

  useEffect(() => {
    if (!isElectron || typeof window === "undefined") return;
    const shortcutsApi = window.electronAPI?.shortcuts;
    const screenApi = window.electronAPI?.screen;

    if (shortcutsApi) {
      void shortcutsApi.getStatus().then(setStatus);
    }
    if (screenApi?.getDisplays) {
      void screenApi.getDisplays().then(setDisplaysState);
    }

    const unsubShortcuts = shortcutsApi?.onStatusChanged(setStatus);
    const unsubDisplays = screenApi?.onDisplaysChanged?.(setDisplaysState);
    return () => {
      unsubShortcuts?.();
      unsubDisplays?.();
    };
  }, [isElectron]);

  const handleSelectCaptureDisplay = async (
    preference: CaptureDisplayPreference,
  ) => {
    const api = window.electronAPI?.screen;
    if (!api?.setCaptureDisplay || savingDisplay) return;
    onError(null);
    onInfo(null);
    setSavingDisplay(true);
    try {
      const next = await api.setCaptureDisplay(preference);
      setDisplaysState(next);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingDisplay(false);
    }
  };

  // Ensure OS-level global shortcuts are resumed if this section unmounts mid-recording.
  useEffect(() => {
    return () => {
      if (recordingActiveRef.current) {
        recordingActiveRef.current = false;
        void window.electronAPI?.shortcuts?.setRecording?.(false);
      }
    };
  }, []);

  // Auto-focus the live capture pill whenever a row enters recording mode.
  useEffect(() => {
    if (recordingAction) {
      capturePillRef.current?.focus();
    }
  }, [recordingAction]);

  const clearRecordingUi = useCallback(() => {
    setRecordingAction(null);
    setCapturedAccelerator(null);
    setPreviewKeys(null);
    setRecordingError(null);
  }, []);

  const startRecording = useCallback(
    (action: GlobalShortcutAction) => {
      if (busy || savingAction) return;
      onError(null);
      onInfo(null);
      setCapturedAccelerator(null);
      setPreviewKeys(null);
      setRecordingError(null);
      if (!recordingActiveRef.current) {
        recordingActiveRef.current = true;
        void window.electronAPI?.shortcuts?.setRecording?.(true);
      }
      setRecordingAction(action);
    },
    [busy, onError, onInfo, savingAction],
  );

  const cancelRecording = useCallback(() => {
    clearRecordingUi();
    if (recordingActiveRef.current) {
      recordingActiveRef.current = false;
      void window.electronAPI?.shortcuts?.setRecording?.(false);
    }
  }, [clearRecordingUi]);

  const saveCapturedShortcut = useCallback(
    async (action: GlobalShortcutAction, accelerator: string) => {
      const api = window.electronAPI?.shortcuts;
      if (!api?.setShortcut) {
        setRecordingError(
          "Shortcut remapping requires an updated desktop build.",
        );
        return;
      }
      onError(null);
      onInfo(null);
      setRecordingError(null);
      setSavingAction(action);
      try {
        const result = await api.setShortcut(action, accelerator);
        setStatus(result.status);
        if (result.ok) {
          recordingActiveRef.current = false;
          clearRecordingUi();
          const label =
            result.status.shortcuts.find((s) => s.action === action)?.label ??
            action;
          onInfo(`Updated "${label}" shortcut.`);
        } else {
          // Keep recording mode open so the user can press another combo or Esc.
          setRecordingError(result.error);
        }
      } catch (err) {
        setRecordingError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingAction(null);
      }
    },
    [clearRecordingUi, onError, onInfo],
  );

  // Capture keystrokes in the capture phase while recording so in-app hotkeys
  // (e.g. Alt+S, Esc) do not interfere with shortcut recording.
  useEffect(() => {
    if (!recordingAction) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (savingAction) return;

      const result = captureShortcutFromKeyEvent(event, { isMac });
      switch (result.kind) {
        case "cancel":
          cancelRecording();
          break;
        case "confirm":
          if (capturedAccelerator) {
            void saveCapturedShortcut(recordingAction, capturedAccelerator);
          }
          break;
        case "modifier-only":
          setPreviewKeys(result.previewKeys);
          setRecordingError(null);
          break;
        case "invalid":
          setPreviewKeys(null);
          setRecordingError(result.error);
          break;
        case "captured":
          setPreviewKeys(null);
          setRecordingError(null);
          setCapturedAccelerator(result.accelerator);
          break;
      }
    };

    const handleKeyUp = () => {
      setPreviewKeys(null);
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    window.addEventListener("keyup", handleKeyUp, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      window.removeEventListener("keyup", handleKeyUp, { capture: true });
    };
  }, [
    cancelRecording,
    capturedAccelerator,
    isMac,
    recordingAction,
    saveCapturedShortcut,
    savingAction,
  ]);
  const handleToggleEnabled = async () => {
    const api = window.electronAPI?.shortcuts;
    if (!api || !status) return;
    if (recordingAction) {
      recordingActiveRef.current = false;
      clearRecordingUi();
    }
    onError(null);
    onInfo(null);
    setBusy(true);
    try {
      const next = await api.setEnabled(!status.enabled);
      setStatus(next);
      onInfo(
        next.enabled
          ? "OS-level global shortcuts enabled."
          : "OS-level global shortcuts disabled.",
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReregister = async () => {
    const api = window.electronAPI?.shortcuts;
    if (!api) return;
    if (recordingAction) {
      recordingActiveRef.current = false;
      clearRecordingUi();
    }
    onError(null);
    onInfo(null);
    setBusy(true);
    try {
      const next = await api.reregister();
      setStatus(next);
      const conflicts = next.shortcuts.filter((s) => !s.registered).length;
      if (!next.enabled) {
        onInfo("Global shortcuts are currently disabled.");
      } else if (conflicts === 0) {
        onInfo("All global shortcuts are registered at the OS level.");
      } else {
        onError(
          `${conflicts} shortcut${conflicts === 1 ? "" : "s"} could not be registered because another app already owns them.`,
        );
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResetSingle = async (entry: GlobalShortcutEntry) => {
    const api = window.electronAPI?.shortcuts;
    if (!api?.resetShortcut) return;
    if (recordingAction) {
      recordingActiveRef.current = false;
      clearRecordingUi();
    }
    onError(null);
    onInfo(null);
    setSavingAction(entry.action);
    try {
      const result = await api.resetShortcut(entry.action);
      setStatus(result.status);
      if (result.ok) {
        onInfo(`Restored default shortcut for "${entry.label}".`);
      } else {
        onError(result.error);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingAction(null);
    }
  };

  const handleResetAll = async () => {
    const api = window.electronAPI?.shortcuts;
    if (!api?.resetAll) return;
    if (recordingAction) {
      recordingActiveRef.current = false;
      clearRecordingUi();
    }
    onError(null);
    onInfo(null);
    setBusy(true);
    try {
      const next = await api.resetAll();
      setStatus(next);
      onInfo("Restored all global shortcuts to defaults.");
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const registeredCount =
    status?.shortcuts.filter((s) => s.registered).length ?? 0;
  const totalCount = status?.shortcuts.length ?? 0;
  const hasConflicts =
    Boolean(status?.enabled) && totalCount > 0 && registeredCount < totalCount;
  const effectiveDisplayPref: CaptureDisplayPreference =
    displaysState?.effectivePreference ?? "cursor";
  const pinnedDisplayDisconnected = Boolean(
    displaysState &&
      displaysState.preference.startsWith("display:") &&
      displaysState.effectivePreference === "cursor",
  );
  const hasCustomShortcuts = Boolean(status?.shortcuts.some((s) => s.isCustom));
  const stealthAccelerator =
    status?.shortcuts.find((s) => s.action === "toggle-stealth")?.accelerator ??
    "CommandOrControl+Shift+E";

  return (
    <section className="w-full space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-text-primary">
            Shortcuts
          </h2>
          <p className="mt-0.5 text-xs text-text-secondary">
            OS-level global hotkeys (zero browser focus steal) and in-app
            keyboard shortcuts.
          </p>
        </div>
        {isElectron && status && (
          <span className="eco-pill">
            <span
              aria-hidden
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                !status.enabled
                  ? "bg-text-tertiary"
                  : hasConflicts
                    ? "bg-warning"
                    : "bg-accent",
              )}
            />
            {!status.enabled
              ? "Disabled"
              : `${registeredCount}/${totalCount} OS-active`}
          </span>
        )}
      </header>

      {/* Screen Capture Target */}
      {isElectron && displaysState && (
        <div className="space-y-3">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-text-secondary">
              Screen Capture Target
            </h3>
          </div>

          <div className="overflow-hidden rounded-md border border-border-default bg-surface-elevated">
            <div className="border-b border-border-subtle px-4 py-3">
              <p className="text-xs font-medium text-text-primary">
                Capture Display
              </p>
              <p className="mt-0.5 text-[11px] text-text-tertiary">
                Choose which monitor screenshots capture when your overlay rests
                on another screen.
              </p>
              {pinnedDisplayDisconnected && (
                <p className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-warning">
                  <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                  Previously pinned monitor disconnected — falling back to
                  Cursor display.
                </p>
              )}
            </div>

            <RadioGroup
              value={effectiveDisplayPref}
              onValueChange={(value) =>
                void handleSelectCaptureDisplay(
                  value as CaptureDisplayPreference,
                )
              }
              aria-label="Capture Display"
              className="divide-y divide-border-subtle"
            >
              {(
                [
                  {
                    value: "cursor" as CaptureDisplayPreference,
                    title: "Follow Cursor Display (Recommended)",
                    subtitle:
                      "Captures whichever monitor your pointer is currently on.",
                  },
                  {
                    value: "overlay" as CaptureDisplayPreference,
                    title: "Overlay Display",
                    subtitle:
                      "Always captures whichever monitor the copilot window is on.",
                  },
                  ...displaysState.displays.map((d) => ({
                    value: `display:${d.id}` as CaptureDisplayPreference,
                    title: d.isPrimary ? `${d.label} (Primary)` : d.label,
                    subtitle: `${d.width} × ${d.height} · ${
                      d.isOverlayDisplay ? "Overlay display" : "Pinned monitor"
                    }`,
                  })),
                ] as const
              ).map((option) => {
                const selected = effectiveDisplayPref === option.value;
                return (
                  <RadioGroupItem
                    key={option.value}
                    value={option.value}
                    disabled={savingDisplay}
                    className={cn(
                      "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected
                        ? "bg-accent-muted/40"
                        : "hover:bg-surface-overlay/50",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full",
                        selected
                          ? "border-2 border-accent"
                          : "border border-border-strong bg-surface-overlay",
                      )}
                    >
                      <span
                        className={cn(
                          "h-2 w-2 rounded-full",
                          selected ? "bg-accent" : "bg-transparent",
                        )}
                      />
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-xs font-medium text-text-primary">
                        {option.title}
                      </span>
                      <span className="text-[11px] text-text-tertiary">
                        {option.subtitle}
                      </span>
                    </span>
                  </RadioGroupItem>
                );
              })}
            </RadioGroup>
          </div>
        </div>
      )}

      {/* Global OS-Level Shortcuts */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-text-secondary">
              Global Shortcuts (OS-Level)
            </h3>
            <p className="mt-0.5 text-[11px] text-text-tertiary">
              Intercepted by your OS before any browser or webpage sees them —
              click any shortcut to remap it.
            </p>
          </div>
        </div>

        {!isElectron ? (
          <div className="rounded-md border border-border-default bg-surface-elevated p-4 text-xs text-text-secondary">
            <div className="flex items-center gap-2 font-medium text-text-primary">
              <Keyboard className="h-4 w-4 text-accent-text" />
              Desktop app required
            </div>
            <p className="mt-1.5 leading-relaxed">
              OS-level global shortcuts are only available in the desktop
              Electron app, where macOS and Windows can intercept hotkeys before
              your browser receives them.
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border-default bg-surface-elevated px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-text-primary">
                  OS-level hotkey interception
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-text-tertiary">
                  Turn on Stealth Lock (
                  <Kbd
                    keys={acceleratorToKbdKeys(stealthAccelerator)}
                    size="xs"
                    accessible
                    className="mx-0.5 text-text-secondary"
                  />
                  ) during interviews so even hovering or clicking over the
                  overlay passes straight through to your browser.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {hasCustomShortcuts && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy || savingAction !== null}
                    onClick={() => void handleResetAll()}
                    title="Restore all global shortcuts to defaults"
                  >
                    <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                    Reset all
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy || !status?.enabled || savingAction !== null}
                  onClick={() => void handleReregister()}
                  title="Re-register all shortcuts with the OS"
                >
                  <RefreshCw
                    className={cn("mr-1.5 h-3.5 w-3.5", busy && "animate-spin")}
                  />
                  Re-check
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={status?.enabled ? "secondary" : "default"}
                  disabled={busy || !status || savingAction !== null}
                  onClick={() => void handleToggleEnabled()}
                >
                  {status?.enabled ? "Disable" : "Enable"}
                </Button>
              </div>
            </div>

            <div className="overflow-hidden rounded-md border border-border-default bg-surface-elevated">
              <table className="w-full border-collapse">
                <thead className="sr-only">
                  <tr>
                    <th scope="col">Action</th>
                    <th scope="col">Shortcut</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {(status?.shortcuts ?? []).map((entry) => {
                    const isNew = NEW_SHORTCUT_ACTIONS.has(entry.action);
                    const isRowRecording = recordingAction === entry.action;
                    const isRowSaving = savingAction === entry.action;
                    const isConflict =
                      Boolean(status?.enabled) && !entry.registered;
                    const conflictId = isConflict
                      ? `shortcut-conflict-${entry.action}`
                      : undefined;
                    const captureHintId = `shortcut-capture-hint-${entry.action}`;
                    const captureErrorId = `shortcut-capture-error-${entry.action}`;
                    const currentShortcutKeys = acceleratorToKbdKeys(
                      entry.accelerator,
                    );
                    const currentShortcutLabel = formatAccessibleShortcut(
                      currentShortcutKeys,
                      { isMac },
                    );
                    const capturedShortcutLabel = capturedAccelerator
                      ? formatAccessibleShortcut(
                          acceleratorToKbdKeys(capturedAccelerator),
                          { isMac },
                        )
                      : null;

                    return (
                      <tr
                        key={entry.action}
                        className={cn(
                          "group transition-colors",
                          isRowRecording
                            ? "bg-accent-muted"
                            : isNew
                              ? "bg-accent-muted/20 hover:bg-surface-overlay/40"
                              : "hover:bg-surface-overlay/40",
                        )}
                      >
                        <th
                          scope="row"
                          className={cn(
                            "py-2.5 pl-4 pr-3 text-left align-middle font-normal",
                            isRowRecording && "border-l-2 border-l-accent",
                          )}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              aria-hidden
                              className={cn(
                                "h-2 w-2 shrink-0 rounded-full",
                                !status?.enabled
                                  ? "bg-text-tertiary"
                                  : entry.registered
                                    ? "bg-accent"
                                    : "bg-warning",
                              )}
                            />
                            <span className="text-xs font-medium text-text-primary">
                              {entry.label}
                            </span>
                            {isNew && (
                              <span className="rounded bg-accent-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent-text">
                                New
                              </span>
                            )}
                            {entry.isCustom && (
                              <span className="rounded border border-border-default bg-surface-overlay px-1.5 py-0.5 font-mono text-[10px] text-text-secondary">
                                Custom
                              </span>
                            )}
                            {status?.enabled &&
                              (entry.registered ? (
                                <span className="inline-flex items-center gap-1 font-mono text-[10px] text-accent-text">
                                  <CheckCircle2
                                    className="h-3 w-3"
                                    aria-hidden
                                  />
                                  OS-active
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded bg-warning/15 px-1.5 py-0.5 font-mono text-[10px] text-warning">
                                  <AlertTriangle
                                    className="h-3 w-3"
                                    aria-hidden
                                  />
                                  Conflict
                                </span>
                              ))}
                          </div>
                          <p className="mt-0.5 pl-4 text-[11px] text-text-tertiary">
                            {entry.description}
                          </p>
                          {isConflict && (
                            <p
                              id={conflictId}
                              className="mt-1 pl-4 text-[11px] text-warning"
                            >
                              Conflict: another application has already
                              registered this shortcut.
                            </p>
                          )}
                        </th>

                        <td className="py-2.5 pl-3 pr-4 text-right align-middle">
                          {isRowRecording ? (
                            <div className="flex shrink-0 items-start justify-end gap-2">
                              <div className="flex flex-col items-end">
                                <div
                                  ref={capturePillRef}
                                  tabIndex={0}
                                  role="textbox"
                                  aria-readonly="true"
                                  aria-label={`Recording shortcut for ${entry.label}`}
                                  aria-describedby={
                                    recordingError
                                      ? captureErrorId
                                      : captureHintId
                                  }
                                  className="inline-flex min-w-[116px] items-center justify-center rounded border border-accent bg-surface-inset px-2.5 py-1 font-mono text-xs text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-surface-base"
                                >
                                  {previewKeys && previewKeys.length > 0 ? (
                                    <Kbd
                                      keys={[...previewKeys, "…"]}
                                      size="sm"
                                      accessible
                                      className="text-accent-text"
                                    />
                                  ) : capturedAccelerator ? (
                                    <Kbd
                                      keys={acceleratorToKbdKeys(
                                        capturedAccelerator,
                                      )}
                                      size="sm"
                                      accessible
                                      className="text-accent-text"
                                    />
                                  ) : (
                                    <span>Press keys...</span>
                                  )}
                                </div>
                                <span
                                  className="sr-only"
                                  aria-live="polite"
                                  aria-atomic="true"
                                >
                                  {capturedShortcutLabel
                                    ? `Captured ${capturedShortcutLabel}. Press Enter to save or Escape to cancel.`
                                    : ""}
                                </span>
                                {recordingError ? (
                                  <span
                                    id={captureErrorId}
                                    role="alert"
                                    className="mt-1 max-w-[260px] text-right text-[11px] text-warning"
                                  >
                                    {recordingError}
                                  </span>
                                ) : (
                                  <span
                                    id={captureHintId}
                                    className="mt-1 text-[11px] text-accent-text"
                                  >
                                    Press up to 3 keys · Esc to cancel
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={!capturedAccelerator || isRowSaving}
                                  onClick={() => {
                                    if (capturedAccelerator) {
                                      void saveCapturedShortcut(
                                        entry.action,
                                        capturedAccelerator,
                                      );
                                    }
                                  }}
                                  title="Save shortcut"
                                  aria-label={`Save shortcut for ${entry.label}`}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded bg-accent text-accent-foreground transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-40"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={isRowSaving}
                                  onClick={cancelRecording}
                                  title="Cancel"
                                  aria-label={`Cancel recording for ${entry.label}`}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded border border-border-default bg-surface-overlay text-text-secondary transition-colors hover:text-text-primary disabled:pointer-events-none disabled:opacity-40"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex shrink-0 items-center justify-end gap-1.5">
                              <span
                                aria-hidden="true"
                                className="text-[11px] text-text-tertiary opacity-0 transition-opacity group-hover:opacity-100"
                              >
                                Edit
                              </span>
                              {entry.isCustom && (
                                <button
                                  type="button"
                                  disabled={busy || savingAction !== null}
                                  onClick={() => void handleResetSingle(entry)}
                                  title="Reset to default"
                                  aria-label={`Reset ${entry.label} to default`}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary disabled:pointer-events-none disabled:opacity-40"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy || savingAction !== null}
                                onClick={() => startRecording(entry.action)}
                                title={`Click to remap ${entry.label}`}
                                aria-label={`Remap ${entry.label} shortcut, currently ${currentShortcutLabel}`}
                                aria-describedby={conflictId}
                                className={cn(
                                  "inline-flex items-center rounded border px-1.5 py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                                  isConflict
                                    ? "border-warning/60 bg-surface-overlay text-warning hover:border-warning"
                                    : "border-border-default bg-surface-overlay text-text-primary hover:border-accent/60",
                                )}
                              >
                                <Kbd
                                  keys={currentShortcutKeys}
                                  size="sm"
                                  className="text-current"
                                />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* In-App Shortcuts */}
      <div className="space-y-3">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-text-secondary">
            In-App Shortcuts
          </h3>
          <p className="mt-0.5 text-[11px] text-text-tertiary">
            Active whenever the Copilot window is unlocked and focused.
          </p>
        </div>

        <div className="overflow-hidden rounded-md border border-border-default bg-surface-elevated">
          <table className="w-full border-collapse">
            <thead className="sr-only">
              <tr>
                <th scope="col">Action</th>
                <th scope="col">Shortcut</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {IN_APP_SHORTCUTS.map((item) => (
                <tr key={item.id}>
                  <th
                    scope="row"
                    className="py-2.5 pl-4 pr-3 text-left align-middle font-normal"
                  >
                    <span className="text-xs font-medium text-text-primary">
                      {item.label}
                    </span>
                    <p className="mt-0.5 text-[11px] text-text-tertiary">
                      {item.description}
                    </p>
                  </th>
                  <td className="py-2.5 pl-3 pr-4 text-right align-middle">
                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                      {item.combos.map((combo, idx) => (
                        <Fragment
                          // biome-ignore lint/suspicious/noArrayIndexKey: static shortcut table
                          key={idx}
                        >
                          {idx > 0 && <span className="sr-only">, </span>}
                          <Kbd
                            keys={combo}
                            size="sm"
                            accessible
                            className="text-text-primary"
                          />
                        </Fragment>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
