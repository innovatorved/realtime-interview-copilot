import {
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  screen,
  shell,
  systemPreferences,
} from "electron";

import {
  buildCaptureVerificationMetadata,
  buildScreenDisplaysState,
  normalizeCaptureDisplayPreference,
  normalizeScreenCaptureTarget,
  resolveCaptureDisplay,
  selectCaptureSource,
} from "../captureDisplay";
import type {
  CaptureDisplayPreference,
  ScreenAccessStatus,
  ScreenCaptureOptions,
  ScreenCaptureResult,
  ScreenCaptureTarget,
  ScreenDisplaysState,
} from "../types";
import { loadWindowState, writeStateValue } from "../windowState";
import { isContentProtectionEnabled, revealWindowInactive } from "./window";

type WindowAccessor = () => BrowserWindow | null;

const SCREEN_DISPLAYS_CHANGED_CHANNEL = "screen:displays-changed";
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

function getSavedCaptureDisplayPreference(): CaptureDisplayPreference {
  return normalizeCaptureDisplayPreference(loadWindowState().captureDisplay);
}

function getCursorDisplaySafe(): Electron.Display | null {
  try {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  } catch {
    return null;
  }
}

function getOverlayDisplaySafe(
  w: BrowserWindow | null,
): Electron.Display | null {
  if (!w || w.isDestroyed()) return null;
  try {
    return screen.getDisplayMatching(w.getBounds());
  } catch {
    return null;
  }
}

function buildCurrentDisplaysState(
  w: BrowserWindow | null,
): ScreenDisplaysState {
  const preference = getSavedCaptureDisplayPreference();
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const overlay = getOverlayDisplaySafe(w);
  return buildScreenDisplaysState({
    preference,
    displays,
    primaryDisplayId: primary.id,
    overlayDisplayId: overlay?.id ?? null,
  });
}

function broadcastDisplaysChanged(getWindow: WindowAccessor): void {
  const w = getWindow();
  if (!w || w.isDestroyed()) return;
  try {
    w.webContents.send(
      SCREEN_DISPLAYS_CHANGED_CHANNEL,
      buildCurrentDisplaysState(w),
    );
  } catch {
    /* best-effort */
  }
}

async function captureWindowDisplay(
  w: BrowserWindow | null,
  target: ScreenCaptureTarget = "preference",
): Promise<ScreenCaptureResult> {
  try {
    const preference =
      target === "overlay" ? "overlay" : getSavedCaptureDisplayPreference();
    const overlayDisplay = getOverlayDisplaySafe(w);
    const targetDisplay = resolveCaptureDisplay({
      preference,
      displays: screen.getAllDisplays(),
      cursorDisplay: getCursorDisplaySafe(),
      overlayDisplay,
      primaryDisplay: screen.getPrimaryDisplay(),
    });
    const { width, height } = targetDisplay.size;
    const longEdge = Math.max(width, height, 1);
    const scale = longEdge > MAX_CAPTURE_EDGE ? MAX_CAPTURE_EDGE / longEdge : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: {
        width: targetW,
        height: targetH,
      },
    });

    const primary = selectCaptureSource(sources, targetDisplay.id);
    if (!primary || primary.thumbnail.isEmpty()) {
      return { success: false, error: "No screen source available" };
    }

    const jpegBuf = primary.thumbnail.toJPEG(82);
    const dataUrl = `data:image/jpeg;base64,${jpegBuf.toString("base64")}`;
    return {
      success: true,
      dataUrl,
      ...buildCaptureVerificationMetadata({
        sourceDisplayId: primary.display_id,
        overlayDisplayId: overlayDisplay?.id ?? null,
        contentProtectionEnabled: isContentProtectionEnabled(),
      }),
    };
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
    if (process.platform === "win32") {
      await shell.openExternal("ms-settings:sound");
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

  ipcMain.handle("screen:get-displays", () =>
    buildCurrentDisplaysState(getWindow()),
  );

  ipcMain.handle("screen:set-capture-display", (_, rawPreference: unknown) => {
    const next = normalizeCaptureDisplayPreference(rawPreference);
    writeStateValue("captureDisplay", next);
    const state = buildCurrentDisplaysState(getWindow());
    broadcastDisplaysChanged(getWindow);
    return state;
  });

  ipcMain.handle(
    "screen:capture",
    async (_, rawOptions?: ScreenCaptureOptions) => {
      const target = normalizeScreenCaptureTarget(rawOptions);
      if (target === "preference" && pendingShortcutCapture) {
        const pending = pendingShortcutCapture;
        clearPendingShortcutCapture();
        if (Date.now() - pending.capturedAt <= SHORTCUT_CAPTURE_TTL_MS) {
          return pending.result;
        }
      }
      return captureWindowDisplay(getWindow(), target);
    },
  );
}

let displayListenersInstalled = false;

/** Subscribe to OS display connect/disconnect/metric changes (call after app.whenReady). */
export function initScreenDisplayListeners(getWindow: WindowAccessor): void {
  if (displayListenersInstalled) return;
  displayListenersInstalled = true;
  const onDisplaysUpdated = () => broadcastDisplaysChanged(getWindow);
  screen.on("display-added", onDisplaysUpdated);
  screen.on("display-removed", onDisplaysUpdated);
  screen.on("display-metrics-changed", onDisplaysUpdated);
}

/** Capture the display BEFORE revealing the window, then trigger Ask AI with
 *  the screenshot pre-attached. Respects No-Focus (Stealth) mode so the
 *  browser/webpage keeps focus when non-focusing overlay mode is active. */
export function triggerCaptureAndAsk(getWindow: WindowAccessor): void {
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

      // Always reveal without stealing focus from the active browser/webpage.
      revealWindowInactive(w);
      w.webContents.send("screen:capture-and-ask");
    } finally {
      captureInFlight = false;
    }
  })();
}
