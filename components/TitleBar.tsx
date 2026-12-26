"use client";

import {
  Eye,
  EyeOff,
  ListChecks,
  Maximize2,
  Minimize2,
  Minus,
  Pin,
  PinOff,
  Plus,
  Rows3,
  Settings,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useAppBackdrop } from "@/components/AppBackdropContext";
import { LogoMark } from "@/components/brand/v-logo";
import { useInterviewContext } from "@/components/InterviewContextProvider";
import { SignalStrip } from "@/components/shell/SignalStrip";
import { UserMenu } from "@/components/shell/UserMenu";
import { WorkspaceTabs } from "@/components/shell/WorkspaceTabs";
import { useTab } from "@/components/TabContext";
import { Button } from "@/components/ui/button";
import {
  asAppSessionUser,
  authClient,
  isApprovedSessionUser,
  signOutAndTrack,
} from "@/lib/auth-client";
import {
  onSignInVisibilityChanged,
  requestSignIn,
} from "@/lib/auth-events";
import { APP_DISPLAY_NAME } from "@/lib/constant";
import { useLocalMode } from "@/lib/local-mode";
import { PREFLIGHT_OPEN_EVENT } from "@/lib/preflight";
import { cn } from "@/lib/utils";

export default function TitleBar() {
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState(true);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isStealth, setIsStealth] = useState(false);
  const [updateStateType, setUpdateStateType] = useState<string | null>(null);
  const [updateToast, setUpdateToast] = useState<string | null>(null);
  const { backdropOpacity, adjustBackdropOpacity, isElectron } =
    useAppBackdrop();
  const { data: session } = authClient.useSession();
  const localModeEnabled = useLocalMode();
  const [signInOpen, setSignInOpen] = useState(false);
  const {
    activeTab,
    setActiveTab,
    toggleSettings,
    compactMode,
    setCompactMode,
  } = useTab();
  const { saveContext } = useInterviewContext();

  useEffect(() => {
    return onSignInVisibilityChanged(setSignInOpen);
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined" && window.electronAPI) {
      window.electronAPI.windowIsAlwaysOnTop().then(setIsAlwaysOnTop);
      window.electronAPI.windowIsMaximized().then(setIsMaximized);
      window.electronAPI.windowIsStealth?.().then(setIsStealth);

      if (window.electronAPI.updaterGetStatus) {
        void window.electronAPI
          .updaterGetStatus()
          .then((s) => setUpdateStateType(s.type));
      }
      const unsubs: Array<() => void> = [];
      if (window.electronAPI.onWindowStealthChanged) {
        unsubs.push(window.electronAPI.onWindowStealthChanged(setIsStealth));
      }
      if (window.electronAPI.onUpdaterStatus) {
        unsubs.push(
          window.electronAPI.onUpdaterStatus((status) => {
            setUpdateStateType(status.type);
            if (status.type === "downloaded") {
              // Non-modal toast so the user can act even after dismissing
              // the native dialog.
              setUpdateToast(
                `Update v${status.version} is ready — restart to install.`,
              );
            }
          }),
        );
      }
      if (unsubs.length > 0) {
        return () => {
          for (const unsub of unsubs) unsub();
        };
      }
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
  const handleStealthDragMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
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

  const handleLogout = () => void signOutAndTrack();

  const toggleCompactMode = () => {
    setCompactMode(!compactMode);
    void saveContext();
  };

  if (!isElectron) {
    return null;
  }

  const extendedUser = asAppSessionUser(session?.user);
  const isBanned = Boolean(extendedUser?.isBanned);
  const isApprovedUser = isApprovedSessionUser(session?.user);
  const isPendingApproval = Boolean(
    extendedUser?.id && !isBanned && !extendedUser.isApproved,
  );
  const isWorkspaceUnlocked =
    !isBanned &&
    !signInOpen &&
    (isApprovedUser || isPendingApproval || localModeEnabled);

  const noDragStyle = { WebkitAppRegion: "no-drag" } as React.CSSProperties;
  const isMac =
    typeof window !== "undefined" && window.electronAPI?.platform === "darwin";
  const stealthShortcutLabel = isMac ? "⌘⇧E" : "Ctrl+Shift+E";

  return (
    <div
      data-clickable
      data-window-chrome
      onMouseDown={handleStealthDragMouseDown}
      className={cn(
        "titlebar-chrome fixed left-0 right-0 top-0 z-50 flex h-8 select-none flex-col",
        isStealth && "cursor-grab active:cursor-grabbing",
      )}
      style={
        {
          WebkitAppRegion: isStealth ? "no-drag" : "drag",
        } as React.CSSProperties
      }
    >
      {isWorkspaceUnlocked && !compactMode && (
        <SignalStrip activeTab={activeTab} />
      )}
      <div className="flex min-h-0 flex-1 items-center justify-between px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <LogoMark size="xs" />
          <span
            className={cn(
              "truncate text-[11px] font-semibold tracking-[-0.01em] text-text-primary",
              isWorkspaceUnlocked && !compactMode && "hidden lg:inline",
            )}
          >
            {APP_DISPLAY_NAME}
          </span>

          {isWorkspaceUnlocked && !compactMode && (
            <WorkspaceTabs
              activeTab={activeTab}
              onTabChange={setActiveTab}
              variant="titlebar"
              style={noDragStyle}
              className="ml-0.5 flex"
            />
          )}
        </div>

        <div
          className="flex items-center gap-1"
          style={noDragStyle}
          data-no-drag
        >
          {isWorkspaceUnlocked && (
            <UserMenu
              user={session?.user ?? null}
              pendingApproval={isPendingApproval}
              onLogout={() => void handleLogout()}
              onSignIn={() => requestSignIn()}
              variant="titlebar"
              className="mr-0.5 hidden sm:flex"
            />
          )}

          {isWorkspaceUnlocked && !compactMode && (
            <Button
              size="icon"
              variant="ghost"
              className="relative h-6 w-6 inline-flex text-text-secondary hover:text-text-primary"
              onClick={() =>
                window.dispatchEvent(new CustomEvent(PREFLIGHT_OPEN_EVENT))
              }
              title="Preflight Check (verify keys & system audio)"
              aria-label="Open Preflight Check"
            >
              <ListChecks className="h-3.5 w-3.5" aria-hidden />
            </Button>
          )}

          {isWorkspaceUnlocked && (
            <Button
              size="icon"
              variant="ghost"
              className={cn(
                "relative h-6 w-6 inline-flex",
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
              title="Settings (⌥S / Alt+S)"
              aria-label="Open Settings"
            >
              <Settings className="h-3.5 w-3.5" />
              {(updateStateType === "available" ||
                updateStateType === "downloading" ||
                updateStateType === "downloaded") && (
                <span
                  aria-hidden
                  className={cn(
                    "absolute right-1 top-1 h-1.5 w-1.5 rounded-full",
                    updateStateType === "downloaded" ? "bg-accent" : "bg-info",
                  )}
                />
              )}
            </Button>
          )}

          <div
            className="flex items-center gap-0.5 rounded-md border border-border-default px-1 py-0.5"
            style={{
              backgroundColor: `color-mix(in srgb, var(--surface-raised) ${Math.round(backdropOpacity * 100)}%, transparent)`,
            }}
          >
            <Button
              size="icon"
              variant="ghost"
              className="h-5 w-5"
              onClick={() => handleBackdropChange(-0.1)}
              title="More see-through (background only)"
            >
              <Minus className="h-3 w-3" />
            </Button>
            <span className="hidden min-w-[26px] text-center text-[10px] font-medium tabular-nums text-text-secondary sm:inline">
              {Math.round(backdropOpacity * 100)}%
            </span>
            <Button
              size="icon"
              variant="ghost"
              className="h-5 w-5"
              onClick={() => handleBackdropChange(0.1)}
              title="Darker background (UI stays sharp)"
            >
              <Plus className="h-3 w-3" />
            </Button>
            <span className="mx-0.5 h-3 w-px bg-border-subtle" aria-hidden />
            <Button
              size="icon"
              variant="ghost"
              className={cn(
                "h-5 w-5",
                isStealth && "bg-accent-muted text-accent-text",
              )}
              onClick={() => void handleToggleStealth()}
              title={
                isStealth
                  ? `Stealth Lock ON — top bar stays clickable, body passes clicks through (click or press ${stealthShortcutLabel} to unlock)`
                  : `Enable Stealth Lock — top bar stays clickable, body passes clicks through (${stealthShortcutLabel})`
              }
            >
              {isStealth ? (
                <EyeOff className="h-3 w-3" />
              ) : (
                <Eye className="h-3 w-3" />
              )}
            </Button>
            {isStealth && (
              <button
                type="button"
                onClick={() => void handleToggleStealth()}
                title={`Stealth Lock ON · Top bar stays clickable (click or press ${stealthShortcutLabel} to unlock)`}
                className="inline-flex cursor-pointer items-center gap-1 rounded bg-accent-muted px-1.5 py-0.5 font-mono text-[9px] font-semibold text-accent-text whitespace-nowrap transition-colors hover:bg-accent/25"
              >
                <span
                  aria-hidden
                  className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse"
                />
                {stealthShortcutLabel} unlock
              </button>
            )}
            <Button
              size="icon"
              variant="ghost"
              className={cn("h-5 w-5", isAlwaysOnTop && "text-info")}
              onClick={handleToggleAlwaysOnTop}
              title={
                isAlwaysOnTop
                  ? "Pinned on top (follows across screens & fullscreen — click to unpin)"
                  : "Pin on top (follows across screens & fullscreen)"
              }
            >
              {isAlwaysOnTop ? (
                <Pin className="h-3 w-3" />
              ) : (
                <PinOff className="h-3 w-3" />
              )}
            </Button>
          </div>

          {isWorkspaceUnlocked && (
            <Button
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
            >
              {compactMode ? (
                <>
                  <Maximize2 className="h-3 w-3" />
                  <span className="text-[10px] font-medium">Full</span>
                </>
              ) : (
                <Rows3 className="h-3 w-3" />
              )}
            </Button>
          )}

          <div className="ml-0.5 flex items-center gap-0.5 border-l border-border-subtle pl-1">
            <Button
              size="icon"
              variant="ghost"
              className="h-5 w-5"
              onClick={handleMinimize}
              title="Minimize"
            >
              <Minimize2 className="h-3 w-3" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-5 w-5"
              onClick={handleMaximize}
              title={isMaximized ? "Restore" : "Maximize"}
            >
              <Maximize2 className="h-3 w-3" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-5 w-5 hover:bg-destructive hover:text-accent-foreground"
              onClick={handleClose}
              title="Close"
            >
              <X className="h-3 w-3" />
            </Button>
          </div>
        </div>
      </div>

      {updateToast && (
        <div
          data-clickable
          className="fixed bottom-14 right-4 z-[95] flex max-w-xs items-center gap-2 rounded-lg border border-border-subtle bg-surface-raised px-3 py-2 shadow-lg animate-fade-in-scale"
          role="status"
        >
          <span className="text-[11px] leading-snug text-text-secondary">
            {updateToast}
          </span>
          {updateStateType === "downloaded" && (
            <button
              type="button"
              className="shrink-0 rounded-md bg-accent px-2 py-1 text-[10px] font-semibold text-accent-foreground hover:opacity-90"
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
            className="shrink-0 rounded p-0.5 text-text-tertiary hover:text-text-primary"
            onClick={() => setUpdateToast(null)}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
}
