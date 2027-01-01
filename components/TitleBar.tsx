"use client";

import {
  Eye,
  EyeOff,
  ListChecks,
  Minus,
  PanelTopOpen,
  PictureInPicture2,
  Pin,
  PinOff,
  Plus,
  Settings,
  Square,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getCompactWidthPresetLabel,
  OVERLAY_TEXT_SCALE_MAX,
  OVERLAY_TEXT_SCALE_MIN,
  OVERLAY_TEXT_SCALE_STEP,
  useAppBackdrop,
} from "@/components/AppBackdropContext";
import { LogoMark } from "@/components/brand/v-logo";
import { useInterviewContextSelector } from "@/components/InterviewContextProvider";
import { BottomRightOverlayPortal } from "@/components/shell/BottomRightOverlayStack";
import { SignalStrip } from "@/components/shell/SignalStrip";
import { UserMenu } from "@/components/shell/UserMenu";
import { WorkspaceTabs } from "@/components/shell/WorkspaceTabs";
import { useTab } from "@/components/TabContext";
import { ActionButton, Button } from "@/components/ui/button";
import {
  StatusIndicator,
  type StatusIndicatorVariant,
} from "@/components/ui/status-indicator";
import { useDismissOnEscape } from "@/hooks/useDismissOnEscape";
import {
  authClient,
  isApprovedSessionUser,
  signOutAndTrack,
} from "@/lib/auth-client";
import { APP_DISPLAY_NAME } from "@/lib/constant";
import { PREFLIGHT_OPEN_EVENT } from "@/lib/preflight";
import { cn } from "@/lib/utils";

export function getSettingsUpdateMeta(updateStateType: string | null): {
  variant: StatusIndicatorVariant | null;
  ariaLabel: string;
  title: string;
} {
  if (updateStateType === "downloaded") {
    return {
      variant: "downloaded",
      ariaLabel: "Open Settings — Update ready to install",
      title: "Settings (⌥S / Alt+S) — Update ready to install",
    };
  }
  if (updateStateType === "downloading") {
    return {
      variant: "updating",
      ariaLabel: "Open Settings — Downloading update",
      title: "Settings (⌥S / Alt+S) — Downloading update",
    };
  }
  if (updateStateType === "available") {
    return {
      variant: "updating",
      ariaLabel: "Open Settings — Update available",
      title: "Settings (⌥S / Alt+S) — Update available",
    };
  }
  return {
    variant: null,
    ariaLabel: "Open Settings",
    title: "Settings (⌥S / Alt+S)",
  };
}

export default function TitleBar() {
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState(true);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isStealth, setIsStealth] = useState(false);
  const [updateStateType, setUpdateStateType] = useState<string | null>(null);
  const [updateToast, setUpdateToast] = useState<string | null>(null);
  const titleBarRef = useRef<HTMLElement>(null);
  const {
    backdropOpacity,
    adjustBackdropOpacity,
    textScale,
    adjustTextScale,
    compactWidthPreset,
    cycleCompactWidthPreset,
    isElectron,
  } = useAppBackdrop();
  const { data: session } = authClient.useSession();
  const {
    activeTab,
    setActiveTab,
    toggleSettings,
    compactMode,
    setCompactMode,
  } = useTab();
  const saveContext = useInterviewContextSelector((s) => s.saveContext);

  useEffect(() => {
    if (typeof window !== "undefined" && window.electronAPI) {
      window.electronAPI.windowIsAlwaysOnTop().then(setIsAlwaysOnTop);
      window.electronAPI.windowIsMaximized().then(setIsMaximized);
      window.electronAPI.windowIsStealth?.().then(setIsStealth);

      let cancelled = false;
      const applyUpdaterStatus = (status: {
        type: string;
        version?: string;
      }) => {
        if (cancelled) return;
        setUpdateStateType(status.type);
        if (status.type === "downloaded") {
          // Non-modal toast so the user can restart when ready without
          // interrupting active work.
          setUpdateToast(
            status.version
              ? `Update v${status.version} is ready — restart to install.`
              : "An update is ready — restart to install.",
          );
        }
      };

      if (window.electronAPI.updaterGetStatus) {
        void window.electronAPI.updaterGetStatus().then(applyUpdaterStatus);
      }
      const unsubs: Array<() => void> = [];
      if (window.electronAPI.onWindowStealthChanged) {
        unsubs.push(window.electronAPI.onWindowStealthChanged(setIsStealth));
      }
      if (window.electronAPI.onUpdaterStatus) {
        unsubs.push(window.electronAPI.onUpdaterStatus(applyUpdaterStatus));
      }
      return () => {
        cancelled = true;
        for (const unsub of unsubs) unsub();
      };
    }
  }, []);

  const handleMinimize = async () => {
    if (window.electronAPI) {
      await window.electronAPI.windowMinimize();
    }
  };

  const handleMaximize = async () => {
    if (window.electronAPI) {
      const maximized = await window.electronAPI.windowMaximize();
      setIsMaximized(maximized);
    }
  };

  const handleClose = async () => {
    if (window.electronAPI) {
      await window.electronAPI.windowClose();
    }
  };

  const handleToggleAlwaysOnTop = async () => {
    if (window.electronAPI) {
      const newState = !isAlwaysOnTop;
      await window.electronAPI.windowAlwaysOnTop(newState);
      setIsAlwaysOnTop(newState);
    }
  };

  const handleToggleStealth = async () => {
    if (!window.electronAPI?.windowSetFocusable) return;
    const nextStealth = !isStealth;
    setIsStealth(nextStealth);
    await window.electronAPI.windowSetFocusable(!nextStealth);
  };

  // On Windows, Electron's `-webkit-app-region: drag` stops working when
  // `setFocusable(false)` (Stealth Mode) is active. Fall back to pointer-based
  // window dragging via IPC so the user can always move the window.
  const handleStealthDragMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (!isStealth || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        "button, a, input, select, textarea, [role='tab'], [data-no-drag]",
      )
    ) {
      return;
    }
    const api = window.electronAPI;
    if (!api?.windowGetPosition || !api?.windowSetPosition) return;
    e.preventDefault();

    const startScreenX = e.screenX;
    const startScreenY = e.screenY;
    let cancelled = false;

    const cleanup = () => {
      cancelled = true;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
    };

    let startWinX = 0;
    let startWinY = 0;
    let ready = false;

    const onMove = (ev: MouseEvent) => {
      if (!ready || cancelled) return;
      void api.windowSetPosition?.(
        startWinX + (ev.screenX - startScreenX),
        startWinY + (ev.screenY - startScreenY),
      );
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);

    void api.windowGetPosition().then(([wx, wy]) => {
      if (cancelled) return;
      startWinX = wx;
      startWinY = wy;
      ready = true;
    });
  };

  const handleBackdropChange = (delta: number) => {
    if (window.electronAPI) {
      adjustBackdropOpacity(delta);
    }
  };

  const handleTextScaleChange = (delta: number) => {
    if (window.electronAPI) {
      adjustTextScale(delta);
    }
  };

  const widthPresetLabel = getCompactWidthPresetLabel(compactWidthPreset);
  const widthPresetName =
    widthPresetLabel === "S"
      ? "Small"
      : widthPresetLabel === "L"
        ? "Large"
        : "Medium";

  const handleLogout = () => void signOutAndTrack();

  const toggleCompactMode = () => {
    setCompactMode(!compactMode);
    void saveContext();
  };

  const dismissUpdateToast = useCallback(() => {
    setUpdateToast(null);
  }, []);

  useDismissOnEscape(
    Boolean(isElectron && updateToast && !compactMode),
    dismissUpdateToast,
  );

  useEffect(() => {
    if (!isElectron || typeof document === "undefined") return;
    const node = titleBarRef.current;
    if (!node) return;

    const syncHeight = () => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      if (height > 0) {
        document.documentElement.style.setProperty(
          "--titlebar-height",
          `${height}px`,
        );
      }
    };

    syncHeight();

    if (typeof ResizeObserver === "undefined") {
      return () => {
        document.documentElement.style.removeProperty("--titlebar-height");
      };
    }

    const observer = new ResizeObserver(syncHeight);
    observer.observe(node);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty("--titlebar-height");
    };
  }, [isElectron]);

  if (!isElectron) {
    return null;
  }

  const isApprovedUser = isApprovedSessionUser(session?.user);
  const settingsUpdateMeta = getSettingsUpdateMeta(updateStateType);

  const noDragStyle = { WebkitAppRegion: "no-drag" } as React.CSSProperties;
  const isMac =
    typeof window !== "undefined" && window.electronAPI?.platform === "darwin";
  const stealthShortcutLabel = isMac ? "⌘⇧E" : "Ctrl+Shift+E";

  return (
    <>
      <header
        ref={titleBarRef}
        data-clickable
        data-window-chrome
        onMouseDown={handleStealthDragMouseDown}
        className={cn(
          "titlebar-chrome fixed left-0 right-0 top-0 z-50 flex min-h-8 select-none flex-col",
          isStealth && "cursor-grab active:cursor-grabbing",
        )}
        style={
          {
            WebkitAppRegion: isStealth ? "no-drag" : "drag",
          } as React.CSSProperties
        }
      >
        {isApprovedUser && !compactMode && (
          <SignalStrip activeTab={activeTab} />
        )}
        <div className="flex min-h-8 flex-1 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <LogoMark size="xs" />
            <span
              className={cn(
                "truncate text-[11px] font-semibold tracking-[-0.01em] text-text-primary",
                isApprovedUser && !compactMode && "hidden lg:inline",
              )}
            >
              {APP_DISPLAY_NAME}
            </span>

            {isApprovedUser && !compactMode && (
              <nav aria-label="Primary navigation" className="ml-0.5 flex">
                <WorkspaceTabs
                  activeTab={activeTab}
                  onTabChange={setActiveTab}
                  variant="titlebar"
                  style={noDragStyle}
                  className="flex flex-wrap"
                />
              </nav>
            )}
          </div>

          <div
            className="ml-auto flex flex-wrap items-center gap-1"
            style={noDragStyle}
            data-no-drag
          >
            {isApprovedUser && session?.user && (
              <UserMenu
                user={session.user}
                onLogout={() => void handleLogout()}
                variant="titlebar"
                className="mr-0.5"
              />
            )}

            {isApprovedUser && !compactMode && (
              <Button
                size="icon-sm"
                variant="ghost"
                className="relative inline-flex text-text-secondary hover:text-text-primary"
                onClick={() =>
                  window.dispatchEvent(new CustomEvent(PREFLIGHT_OPEN_EVENT))
                }
                title="Preflight Check (verify keys & system audio)"
                aria-label="Open Preflight Check"
              >
                <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            )}

            {isApprovedUser && (
              <Button
                size="icon-sm"
                variant="ghost"
                className={cn(
                  "relative inline-flex",
                  activeTab === "settings" &&
                    !compactMode &&
                    "bg-surface-active text-accent-text",
                )}
                onClick={() => {
                  if (compactMode) {
                    setCompactMode(false);
                    setActiveTab("settings");
                  } else {
                    toggleSettings();
                  }
                }}
                title={settingsUpdateMeta.title}
                aria-label={settingsUpdateMeta.ariaLabel}
                aria-pressed={activeTab === "settings" && !compactMode}
              >
                <Settings className="h-3.5 w-3.5" aria-hidden="true" />
                {settingsUpdateMeta.variant && (
                  <StatusIndicator
                    variant={settingsUpdateMeta.variant}
                    size="xs"
                    decorative
                    className="absolute right-0 top-0 rounded-full bg-surface-raised p-px"
                  />
                )}
              </Button>
            )}

            <div
              className="flex items-center gap-0.5 rounded-md border border-border-default px-1 py-px"
              style={{
                backgroundColor: `color-mix(in srgb, var(--surface-raised) ${Math.round(backdropOpacity * 100)}%, transparent)`,
              }}
            >
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => handleBackdropChange(-0.1)}
                title="More see-through (background only)"
                aria-label="Decrease background opacity"
              >
                <Minus className="h-3 w-3" aria-hidden="true" />
              </Button>
              <span className="hidden min-w-[26px] text-center text-[10px] font-medium tabular-nums text-text-secondary sm:inline">
                {Math.round(backdropOpacity * 100)}%
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => handleBackdropChange(0.1)}
                title="Darker background (UI stays sharp)"
                aria-label="Increase background opacity"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
              </Button>
              <span
                className="mx-0.5 h-3 w-px bg-border-subtle"
                aria-hidden="true"
              />
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => handleTextScaleChange(-OVERLAY_TEXT_SCALE_STEP)}
                disabled={textScale <= OVERLAY_TEXT_SCALE_MIN}
                title="Decrease overlay text size"
                aria-label="Decrease overlay text size"
                className="font-mono text-[10px] font-semibold"
              >
                A-
              </Button>
              <span
                className="hidden min-w-[30px] text-center text-[10px] font-medium tabular-nums text-text-secondary sm:inline"
                title={`Overlay text size: ${Math.round(textScale * 100)}%`}
              >
                {Math.round(textScale * 100)}%
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => handleTextScaleChange(OVERLAY_TEXT_SCALE_STEP)}
                disabled={textScale >= OVERLAY_TEXT_SCALE_MAX}
                title="Increase overlay text size"
                aria-label="Increase overlay text size"
                className="font-mono text-[10px] font-semibold"
              >
                A+
              </Button>
              {compactMode && (
                <>
                  <span
                    className="mx-0.5 h-3 w-px bg-border-subtle"
                    aria-hidden="true"
                  />
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={cycleCompactWidthPreset}
                    title={`Compact width: ${widthPresetName} (${compactWidthPreset}px) — click to cycle S / M / L`}
                    aria-label={`Cycle compact overlay width (currently ${widthPresetName}, ${compactWidthPreset}px)`}
                    className="font-mono text-[10px] font-semibold text-text-primary"
                  >
                    {widthPresetLabel}
                  </Button>
                </>
              )}
              <span
                className="mx-0.5 h-3 w-px bg-border-subtle"
                aria-hidden="true"
              />
              <Button
                size="icon-sm"
                variant="ghost"
                className={cn(isStealth && "bg-accent-muted text-accent-text")}
                onClick={() => void handleToggleStealth()}
                title={
                  isStealth
                    ? `Stealth Lock ON — top bar stays clickable, body passes clicks through (click or press ${stealthShortcutLabel} to unlock)`
                    : `Enable Stealth Lock — top bar stays clickable, body passes clicks through (${stealthShortcutLabel})`
                }
                aria-label={
                  isStealth ? "Disable Stealth Lock" : "Enable Stealth Lock"
                }
                aria-pressed={isStealth}
              >
                {isStealth ? (
                  <EyeOff className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <Eye className="h-3 w-3" aria-hidden="true" />
                )}
              </Button>
              {isStealth && (
                <button
                  type="button"
                  onClick={() => void handleToggleStealth()}
                  title={`Stealth Lock ON · Top bar stays clickable (click or press ${stealthShortcutLabel} to unlock)`}
                  className="inline-flex min-h-6 cursor-pointer items-center gap-1 rounded bg-accent-muted px-1.5 py-0.5 font-mono text-[9px] font-semibold text-accent-text whitespace-nowrap transition-colors hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse motion-reduce:animate-none motion-reduce:opacity-100"
                  />
                  {stealthShortcutLabel} unlock
                </button>
              )}
              <Button
                size="icon-sm"
                variant="ghost"
                className={cn(isAlwaysOnTop && "text-info")}
                onClick={handleToggleAlwaysOnTop}
                title={
                  isAlwaysOnTop
                    ? "Pinned on top (follows across screens & fullscreen — click to unpin)"
                    : "Pin on top (follows across screens & fullscreen)"
                }
                aria-label={
                  isAlwaysOnTop ? "Unpin window from top" : "Pin window on top"
                }
                aria-pressed={isAlwaysOnTop}
              >
                {isAlwaysOnTop ? (
                  <Pin className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <PinOff className="h-3 w-3" aria-hidden="true" />
                )}
              </Button>
            </div>

            {isApprovedUser && (
              <ActionButton
                size="sm"
                variant="ghost"
                className={cn(
                  "h-6 gap-1 px-1.5",
                  compactMode && "text-accent-text",
                )}
                onClick={toggleCompactMode}
                title={
                  compactMode
                    ? "Exit compact mode (full layout)"
                    : "Enter compact mode"
                }
                icon={
                  compactMode ? (
                    <PanelTopOpen className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <PictureInPicture2 className="h-3 w-3" aria-hidden="true" />
                  )
                }
                label={compactMode ? "Full" : "Enter compact mode"}
                labelContext={compactMode ? "— exit compact mode" : undefined}
                labelVisibility={compactMode ? "visible" : "sr-only"}
                labelClassName={
                  compactMode ? "text-[10px] font-medium" : undefined
                }
                aria-pressed={compactMode}
              />
            )}

            <div className="ml-0.5 flex items-center gap-0.5 border-l border-border-subtle pl-1">
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={handleMinimize}
                title="Minimize"
                aria-label="Minimize window"
              >
                <Minus className="h-3 w-3" aria-hidden="true" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={handleMaximize}
                title={isMaximized ? "Restore" : "Maximize"}
                aria-label={isMaximized ? "Restore window" : "Maximize window"}
              >
                <Square className="h-3 w-3" aria-hidden="true" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                className="hover:bg-destructive hover:text-accent-foreground"
                onClick={handleClose}
                title="Close"
                aria-label="Close window"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
      </header>

      {updateToast && !compactMode && (
        <BottomRightOverlayPortal>
          <div
            data-clickable
            className="pointer-events-auto order-1 flex w-full items-center justify-between gap-3 rounded-xl border border-border-default bg-surface-elevated px-3.5 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.45)] animate-fade-in-scale"
            role="status"
          >
            <span className="text-xs leading-snug text-text-primary">
              {updateToast}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {updateStateType === "downloaded" && (
                <button
                  type="button"
                  className="shrink-0 cursor-pointer rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent-hover"
                  onClick={() => {
                    setUpdateToast(null);
                    if (window.electronAPI?.updaterInstall) {
                      void window.electronAPI.updaterInstall();
                    } else {
                      void window.electronAPI?.appRelaunch();
                    }
                  }}
                >
                  Restart
                </button>
              )}
              <button
                type="button"
                aria-label="Dismiss update notification"
                className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setUpdateToast(null)}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </BottomRightOverlayPortal>
      )}
    </>
  );
}
