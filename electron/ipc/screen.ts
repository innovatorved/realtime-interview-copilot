import {
  BrowserWindow,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  screen,
  shell,
  systemPreferences,
} from "electron";

import type { ScreenAccessStatus, ScreenCaptureResult } from "../types";

type WindowAccessor = () => BrowserWindow | null;

const MAX_CAPTURE_EDGE = 1920;
const SHORTCUT_CAPTURE_TTL_MS = 5000;

let pendingShortcutCapture: {
  result: ScreenCaptureResult;
  capturedAt: number;
} | null = null;
let pendingCaptureTimer: ReturnType<typeof setTimeout> | null = null;
let captureInFlight = false;

function clearPendingShortcutCapture(): void {
  pendingShortcutCapture = null;
  if (pendingCaptureTimer) {
    clearTimeout(pendingCaptureTimer);
    pendingCaptureTimer = null;
  }
}

/** macOS gates screen capture behind a TCC permission; everywhere else
 *  capture is unconditionally allowed. We treat lookup failures as
 *  `unknown` so the renderer can still attempt a capture (which will
 *  surface a real OS error if it actually fails). */
function getScreenAccess(): ScreenAccessStatus {
  if (process.platform !== "darwin") return "granted";
  try {
    return systemPreferences.getMediaAccessStatus(
      "screen",
    ) as ScreenAccessStatus;
  } catch {
    return "unknown";
  }
}

async function captureWindowDisplay(
  w: BrowserWindow | null,
): Promise<ScreenCaptureResult> {
  try {
    const targetDisplay =
      w && !w.isDestroyed()
        ? screen.getDisplayMatching(w.getBounds())
        : screen.getPrimaryDisplay();
    const { width, height } = targetDisplay.size;
    const longEdge = Math.max(width, height, 1);
    const scale =
      longEdge > MAX_CAPTURE_EDGE ? MAX_CAPTURE_EDGE / longEdge : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: {
        width: targetW,
        height: targetH,
      },
    });

    const targetId = String(targetDisplay.id);
    const primary =
      sources.find((s) => String(s.display_id) === targetId) ??
      sources.find((s) => s.display_id) ??
      sources[0];
    if (!primary || primary.thumbnail.isEmpty()) {
      return { success: false, error: "No screen source available" };
    }

    const jpegBuf = primary.thumbnail.toJPEG(82);
    const dataUrl = `data:image/jpeg;base64,${jpegBuf.toString("base64")}`;
    return { success: true, dataUrl };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Register screen-related IPC handlers + the "capture and ask" global
 *  hotkey. Channel names and payload shapes are preserved verbatim. */
export function registerScreenIpc(getWindow: WindowAccessor): void {
  ipcMain.handle("screen:get-access", () => getScreenAccess());

  ipcMain.handle("screen:open-settings", async () => {
    if (process.platform === "darwin") {
      await shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      );
      return true;
    }
    return false;
  });

  ipcMain.handle("screen:trigger-prompt", async () => {
    try {
      await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 },
      });
    } catch {
      // Permission denied or not available
    }
    return getScreenAccess();
  });

  ipcMain.handle("screen:capture", async () => {
    if (pendingShortcutCapture) {
      const pending = pendingShortcutCapture;
      clearPendingShortcutCapture();
      if (Date.now() - pending.capturedAt <= SHORTCUT_CAPTURE_TTL_MS) {
        return pending.result;
      }
    }
    return captureWindowDisplay(getWindow());
  });
}

/** Register the global hotkey that captures the screen BEFORE showing/focusing
 *  the window, then triggers Ask AI with the screenshot pre-attached. */
export function registerCaptureAndAskShortcut(getWindow: WindowAccessor): void {
  try {
    const ok = globalShortcut.register("CommandOrControl+Shift+1", () => {
      if (captureInFlight) return;
      captureInFlight = true;
      void (async () => {
        try {
          const w = getWindow();
          if (!w || w.isDestroyed()) return;

          const captured = await captureWindowDisplay(w);
          if (w.isDestroyed()) return;

          clearPendingShortcutCapture();
          pendingShortcutCapture = {
            result: captured,
            capturedAt: Date.now(),
          };
          pendingCaptureTimer = setTimeout(() => {
            pendingShortcutCapture = null;
            pendingCaptureTimer = null;
          }, SHORTCUT_CAPTURE_TTL_MS + 100);

          if (w.isMinimized()) w.restore();
          if (!w.isVisible()) w.show();
          w.focus();
          w.webContents.send("screen:capture-and-ask");
        } finally {
          captureInFlight = false;
        }
      })();
    });
    if (!ok) {
      console.warn(
        "[screen] Could not register CommandOrControl+Shift+1 (already in use).",
      );
    }
  } catch (err) {
    console.error("Failed to register global shortcut:", err);
  }
}
