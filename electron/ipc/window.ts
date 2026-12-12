import { BrowserWindow, globalShortcut, ipcMain, screen } from "electron";

import { loadWindowState, writeStateValue } from "../windowState";

const WINDOW_FOCUS_CHANNEL = "window:focus";
const WINDOW_STEALTH_CHANNEL = "window:stealth-changed";

type WindowAccessor = () => BrowserWindow | null;

let stealthActive = false;

function applyStealthMode(w: BrowserWindow, stealth: boolean): boolean {
  stealthActive = stealth;
  try {
    w.setFocusable(!stealth);
    if (!stealth) {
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
    if (w && !w.isDestroyed()) w.setAlwaysOnTop(next);
    writeStateValue("alwaysOnTop", next);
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
      const safeOptions =
        options && typeof options === "object" && "forward" in options
          ? { forward: Boolean(options.forward) }
          : undefined;
      try {
        w.setIgnoreMouseEvents(!!ignore, safeOptions);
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
    return loadWindowState().visibleOnAllWorkspaces === true;
  });

  ipcMain.handle(
    "window-set-visible-on-all-workspaces",
    (_, flag: boolean) => {
      if (process.platform !== "darwin") return false;
      const next = Boolean(flag);
      const w = getWindow();
      if (w && !w.isDestroyed()) {
        try {
          w.setVisibleOnAllWorkspaces(next, { visibleOnFullScreen: next });
        } catch {
          /* not supported on this macOS version */
        }
      }
      writeStateValue("visibleOnAllWorkspaces", next);
      return next;
    },
  );

  ipcMain.handle("window-is-maximized", () => {
    const w = getWindow();
    return w && !w.isDestroyed() ? w.isMaximized() : false;
  });

  ipcMain.handle("window-focus", () => {
    const w = getWindow();
    if (!w || w.isDestroyed() || stealthActive) return;
    if (!w.isVisible()) w.show();
    w.focus();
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

/** Register global shortcut (Cmd/Ctrl+Shift+E) so users can always toggle
 *  Stealth Mode on/off even when the window is non-focusable. */
export function registerStealthShortcut(getWindow: WindowAccessor): void {
  try {
    const ok = globalShortcut.register("CommandOrControl+Shift+E", () => {
      const w = getWindow();
      if (!w || w.isDestroyed()) return;
      applyStealthMode(w, !stealthActive);
    });
    if (!ok) {
      console.warn(
        "[window] Could not register CommandOrControl+Shift+E (already in use).",
      );
    }
  } catch (err) {
    console.warn("[window] Failed to register stealth shortcut:", err);
  }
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
