import { BrowserWindow, ipcMain, screen } from "electron";

import type { WindowStealthStatus } from "../types";
import {
  loadWindowState,
  resolveSkipTaskbar,
  writeStateValue,
} from "../windowState";
import {
  clampNudgedWindowPosition,
  MIN_VISIBLE_OVERLAY_PX,
  WINDOW_NUDGE_STEP_PX,
} from "./window-bounds";

export {
  clampNudgedWindowPosition,
  MIN_VISIBLE_OVERLAY_PX,
  WINDOW_NUDGE_STEP_PX,
};

const WINDOW_FOCUS_CHANNEL = "window:focus";
const WINDOW_STEALTH_CHANNEL = "window:stealth-changed";

type WindowAccessor = () => BrowserWindow | null;

let stealthActive = false;
let contentProtectionEnabled = false;
let skipTaskbarEnabled = resolveSkipTaskbar();

export function isStealthActive(): boolean {
  return stealthActive;
}

export function isContentProtectionEnabled(): boolean {
  return contentProtectionEnabled;
}

export function setContentProtectionState(enabled: boolean): void {
  contentProtectionEnabled = Boolean(enabled);
}

export function setSkipTaskbarState(enabled: boolean): void {
  skipTaskbarEnabled = Boolean(enabled);
}

function getStealthStatus(): WindowStealthStatus {
  return {
    contentProtectionEnabled,
    platform: process.platform,
    skipTaskbar: skipTaskbarEnabled,
  };
}

/** Reveal the overlay if hidden without stealing keyboard focus from the
 *  active browser or webpage. */
export function revealWindowInactive(w: BrowserWindow): void {
  if (w.isDestroyed()) return;
  if (w.isMinimized()) {
    w.restore();
  }
  if (!w.isVisible()) {
    w.showInactive();
    if (w.isAlwaysOnTop()) {
      w.setAlwaysOnTop(true, "screen-saver", 1);
    }
  }
}

export function toggleWindowVisibility(w: BrowserWindow): boolean {
  if (w.isDestroyed()) return false;
  if (w.isVisible()) {
    w.hide();
    return false;
  }
  if (w.isMinimized()) {
    w.restore();
  }
  w.showInactive();
  if (w.isAlwaysOnTop()) {
    w.setAlwaysOnTop(true, "screen-saver", 1);
  }
  return true;
}

/** Apply overlay pin behavior so a pinned window stays above fullscreen apps
 *  (Chrome, Zoom, Safari, VS Code) and follows across macOS Spaces / Desktops.
 *  When unpinned, it stays on its current Space and behaves like a normal window. */
export function applyOverlayPinBehavior(
  w: BrowserWindow,
  alwaysOnTop: boolean,
): void {
  if (w.isDestroyed()) return;
  const followSpaces = loadWindowState().visibleOnAllWorkspaces !== false;

  if (process.platform === "darwin") {
    const shouldFollow = alwaysOnTop && followSpaces;
    try {
      w.setFullScreenable(false);
    } catch {
      /* best-effort */
    }
    if (alwaysOnTop) {
      // "screen-saver" window level reliably floats above macOS fullscreen
      // Spaces without dropping behind when clicking inside the fullscreen app.
      w.setAlwaysOnTop(true, "screen-saver", 1);
    } else {
      w.setAlwaysOnTop(false);
    }
    try {
      // App runs natively as an accessory/LSUIElement overlay on macOS, so
      // skipTransformProcessType keeps macOS from toggling process policy or
      // hiding the window during workspace updates.
      w.setVisibleOnAllWorkspaces(shouldFollow, {
        visibleOnFullScreen: shouldFollow,
        skipTransformProcessType: true,
      });
    } catch {
      /* not supported on this macOS version */
    }
  } else if (alwaysOnTop) {
    w.setAlwaysOnTop(true, "screen-saver", 1);
  } else {
    w.setAlwaysOnTop(false);
  }
}

export function setStealthMode(w: BrowserWindow, stealth: boolean): boolean {
  if (w.isDestroyed()) return false;
  applyStealthMode(w, stealth);
  return stealthActive;
}

function applyStealthMode(w: BrowserWindow, stealth: boolean): boolean {
  stealthActive = stealth;
  try {
    if (stealth) {
      // Keep the overlay non-focusable so hovering/clicking window chrome never
      // steals OS focus from the interview browser, while forwarding mousemove
      // events so the renderer can toggle ignore off only over the titlebar.
      w.setIgnoreMouseEvents(true, { forward: true });
      w.setFocusable(false);
    } else {
      w.setIgnoreMouseEvents(false);
      w.setFocusable(true);
    }
    if (w.isAlwaysOnTop()) {
      applyOverlayPinBehavior(w, true);
    }
    if (!stealth && w.isVisible()) {
      w.focus();
    }
  } catch {
    stealthActive = false;
  }
  if (!w.isDestroyed()) {
    w.webContents.send(WINDOW_STEALTH_CHANNEL, stealthActive);
  }
  return !stealthActive;
}

export function toggleStealthMode(w: BrowserWindow): boolean {
  if (w.isDestroyed()) return false;
  applyStealthMode(w, !stealthActive);
  return stealthActive;
}

/** Window control IPC. Channel names and payload shapes are intentionally
 *  preserved verbatim — they are consumed by the preload script and any
 *  rename would silently break the renderer. */
export function registerWindowIpc(getWindow: WindowAccessor): void {
  ipcMain.handle("window-minimize", () => {
    const w = getWindow();
    if (w && !w.isDestroyed()) w.minimize();
  });

  ipcMain.handle("window-maximize", () => {
    const w = getWindow();
    if (!w || w.isDestroyed()) return false;
    if (w.isMaximized()) {
      w.unmaximize();
      return false;
    }
    w.maximize();
    return true;
  });

  ipcMain.handle("window-close", () => {
    const w = getWindow();
    if (!w || w.isDestroyed()) return;
    if (stealthActive) {
      stealthActive = false;
      try {
        w.setIgnoreMouseEvents(false);
        w.setFocusable(true);
      } catch {
        /* ignore */
      }
    }
    w.close();
  });

  ipcMain.handle("window-always-on-top", (_, flag: boolean) => {
    const next = Boolean(flag);
    const w = getWindow();
    writeStateValue("alwaysOnTop", next);
    if (w && !w.isDestroyed()) {
      applyOverlayPinBehavior(w, next);
    }
    return next;
  });

  ipcMain.handle("window-set-size", (_, width: number, height: number) => {
    const w = getWindow();
    if (!w || w.isDestroyed()) return;
    const [currentWidth, currentHeight] = w.getSize();
    const display = screen.getDisplayMatching(w.getBounds());
    const maxW = display.workAreaSize.width;
    const maxH = display.workAreaSize.height;
    const clamp = (v: number, min: number, max: number) =>
      Math.max(min, Math.min(max, Math.round(v)));
    const nextW =
      Number.isFinite(width) && width > 0
        ? clamp(width, 200, maxW)
        : currentWidth;
    const nextH =
      Number.isFinite(height) && height > 0
        ? clamp(height, 74, maxH)
        : currentHeight;
    if (nextW !== currentWidth || nextH !== currentHeight) {
      const wasResizable = w.isResizable();
      if (!wasResizable) w.setResizable(true);
      w.setSize(nextW, nextH, false);
      if (!wasResizable) w.setResizable(false);
    }
  });

  ipcMain.handle("window-set-resizable", (_, resizable: boolean) => {
    const w = getWindow();
    if (!w || w.isDestroyed()) return false;
    // setResizable on macOS also disables the green "zoom" button which is
    // exactly what we want in compact mode — no drag-edge resize, no zoom.
    w.setResizable(!!resizable);
    return w.isResizable();
  });

  // Used by the compact overlay to make most of its (transparent) surface
  // click-through so the user can click the app behind. The renderer
  // tracks mouse position over interactive regions (toolbar/drawers) and
  // flips this back to false when the cursor enters them. `forward: true`
  // keeps mousemove events flowing into the renderer even while ignored,
  // which is what lets that tracking work.
  ipcMain.handle(
    "window-set-ignore-mouse-events",
    (_, ignore: boolean, options?: { forward?: boolean }) => {
      const w = getWindow();
      if (!w || w.isDestroyed()) return;
      const nextIgnore = Boolean(ignore);
      const safeOptions = stealthActive
        ? nextIgnore
          ? { forward: true }
          : undefined
        : options && typeof options === "object" && "forward" in options
          ? { forward: Boolean(options.forward) }
          : undefined;
      try {
        w.setIgnoreMouseEvents(nextIgnore, safeOptions);
      } catch {
        /* destroyed mid-call — ignore */
      }
    },
  );

  ipcMain.handle("window-is-always-on-top", () => {
    const w = getWindow();
    return w && !w.isDestroyed() ? w.isAlwaysOnTop() : false;
  });

  ipcMain.handle("window-is-visible-on-all-workspaces", () => {
    return loadWindowState().visibleOnAllWorkspaces !== false;
  });

  ipcMain.handle("window-set-visible-on-all-workspaces", (_, flag: boolean) => {
    if (process.platform !== "darwin") return false;
    const next = Boolean(flag);
    writeStateValue("visibleOnAllWorkspaces", next);
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      applyOverlayPinBehavior(w, w.isAlwaysOnTop());
    }
    return next;
  });

  ipcMain.handle("window-is-maximized", () => {
    const w = getWindow();
    return w && !w.isDestroyed() ? w.isMaximized() : false;
  });

  ipcMain.handle("window-is-stealth", () => stealthActive);

  ipcMain.handle("window-get-stealth-status", () => getStealthStatus());

  ipcMain.handle("window-set-skip-taskbar", (_, flag: boolean) => {
    const next = Boolean(flag);
    skipTaskbarEnabled = next;
    writeStateValue("skipTaskbar", next);
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      try {
        w.setSkipTaskbar(next);
      } catch {
        /* best-effort on unsupported platforms */
      }
    }
    return next;
  });

  ipcMain.handle("window-set-focusable", (_, focusable: boolean) => {
    const w = getWindow();
    if (!w || w.isDestroyed()) return true;
    return applyStealthMode(w, !focusable);
  });

  ipcMain.handle("window-get-position", () => {
    const w = getWindow();
    if (!w || w.isDestroyed()) return [0, 0];
    return w.getPosition();
  });

  ipcMain.handle("window-set-position", (_, x: number, y: number) => {
    const w = getWindow();
    if (!w || w.isDestroyed()) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    w.setPosition(Math.round(x), Math.round(y), false);
  });
}

/**
 * Shift the overlay window position by `(dx, dy)` pixels without focusing it,
 * clamping to the matching display's work area so at least 48px remains visible.
 */
export function nudgeWindowPosition(
  w: BrowserWindow,
  dx: number,
  dy: number,
): { x: number; y: number } | null {
  if (w.isDestroyed() || w.isMinimized()) return null;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const bounds = w.getBounds();
  const targetBounds = {
    x: Math.round(bounds.x + dx),
    y: Math.round(bounds.y + dy),
    width: bounds.width,
    height: bounds.height,
  };
  const display = screen.getDisplayMatching(targetBounds);
  const next = clampNudgedWindowPosition(bounds, dx, dy, display.workArea);
  w.setPosition(next.x, next.y, false);
  return next;
}

/** Notify renderer when the OS window gains focus (alt-tab back, etc.). */
export function attachWindowFocusNotifier(window: BrowserWindow): void {
  stealthActive = false;
  const notify = () => {
    if (!window.isDestroyed()) {
      window.webContents.send(WINDOW_FOCUS_CHANNEL);
    }
  };
  window.on("focus", notify);
  window.on("closed", () => {
    stealthActive = false;
  });
}
