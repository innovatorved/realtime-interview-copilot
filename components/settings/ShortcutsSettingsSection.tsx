"use client";

import { AlertTriangle, CheckCircle2, Keyboard, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/Kbd";
import type {
  CaptureDisplayPreference,
  GlobalShortcutAction,
  GlobalShortcutsStatus,
  ScreenDisplaysState,
} from "@/electron";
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

const IN_APP_SHORTCUTS: InAppShortcutItem[] = [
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
    id: "summarize",
    label: "Summarize Transcript",
    description: "Turn the live transcript into structured call notes.",
    combos: [["Mod", "Shift", "↵"]],
  },
  {
    id: "ptt",
    label: "Push-to-Talk Mic (Ask AI)",
    description: "Hold Space to dictate a question; release to auto-send.",
    combos: [["Space"]],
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

function acceleratorToKbdKeys(accelerator: string): string[] {
  return accelerator.split("+").map((part) => {
    if (part === "CommandOrControl") return "Mod";
    return part;
  });
}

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

  const handleToggleEnabled = async () => {
    const api = window.electronAPI?.shortcuts;
    if (!api || !status) return;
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

            <div
              role="radiogroup"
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
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={savingDisplay}
                    onClick={() => void handleSelectCaptureDisplay(option.value)}
                    className={cn(
                      "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors cursor-pointer disabled:opacity-60",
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
                  </button>
                );
              })}
            </div>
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
              work even in fullscreen without stealing focus.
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
                    keys={["Mod", "Shift", "E"]}
                    size="xs"
                    className="mx-0.5 text-text-secondary"
                  />
                  ) during interviews so even hovering or clicking over the
                  overlay passes straight through to your browser.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy || !status?.enabled}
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
                  disabled={busy || !status}
                  onClick={() => void handleToggleEnabled()}
                >
                  {status?.enabled ? "Disable" : "Enable"}
                </Button>
              </div>
            </div>

            <div className="overflow-hidden rounded-md border border-border-default bg-surface-elevated">
              <div className="divide-y divide-border-subtle">
                {(status?.shortcuts ?? []).map((entry) => {
                  const isNew = NEW_SHORTCUT_ACTIONS.has(entry.action);
                  return (
                  <div
                    key={entry.action}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-3 px-4 py-2.5",
                        isNew && "bg-accent-muted/20",
                      )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-text-primary">
                          {entry.label}
                        </span>
                          {isNew && (
                            <span className="rounded bg-accent-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent-text">
                              New
                            </span>
                          )}
                        {status?.enabled &&
                          (entry.registered ? (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-accent-text">
                              <CheckCircle2 className="h-3 w-3" aria-hidden />
                              OS-active
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1 font-mono text-[10px] text-warning"
                              title="Another application has already registered this shortcut"
                            >
                              <AlertTriangle className="h-3 w-3" aria-hidden />
                              Conflict
                            </span>
                          ))}
                      </div>
                      <p className="mt-0.5 text-[11px] text-text-tertiary">
                        {entry.description}
                      </p>
                    </div>
                    <Kbd
                      keys={acceleratorToKbdKeys(entry.accelerator)}
                      size="sm"
                      className="shrink-0 text-text-primary"
                    />
                  </div>
                  );
                })}
              </div>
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
          <div className="divide-y divide-border-subtle">
            {IN_APP_SHORTCUTS.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <span className="text-xs font-medium text-text-primary">
                    {item.label}
                  </span>
                  <p className="mt-0.5 text-[11px] text-text-tertiary">
                    {item.description}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {item.combos.map((combo, idx) => (
                    <Kbd
                      // biome-ignore lint/suspicious/noArrayIndexKey: static shortcut table
                      key={idx}
                      keys={combo}
                      size="sm"
                      className="text-text-primary"
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
