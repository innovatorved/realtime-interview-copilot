import { BrowserWindow, globalShortcut, ipcMain } from "electron";

import type {
  GlobalShortcutAction,
  GlobalShortcutEntry,
  GlobalShortcutsStatus,
} from "../types";
import { loadWindowState, writeStateValue } from "../windowState";
import { triggerCaptureAndAsk } from "./screen";
import {
  revealWindowInactive,
  toggleClickThroughMode,
  toggleStealthMode,
  toggleWindowVisibility,
} from "./window";

type WindowAccessor = () => BrowserWindow | null;

const SHORTCUT_ACTION_CHANNEL = "shortcuts:action";
const SHORTCUT_STATUS_CHANNEL = "shortcuts:status-changed";

interface ShortcutSpec {
  action: GlobalShortcutAction;
  accelerator: string;
  label: string;
  description: string;
  run: (getWindow: WindowAccessor) => void;
}

function dispatchToRenderer(
  getWindow: WindowAccessor,
  action: GlobalShortcutAction,
  options?: { reveal?: boolean },
): void {
  const w = getWindow();
  if (!w || w.isDestroyed()) return;
  if (options?.reveal) {
    revealWindowInactive(w);
  }
  w.webContents.send(SHORTCUT_ACTION_CHANNEL, action);
}

/** OS-level global shortcuts intercepted before any browser or webpage sees
 *  the keystroke. None of these steal focus from the active browser tab. */
const SHORTCUT_SPECS: ShortcutSpec[] = [
  {
    action: "generate-answer",
    accelerator: "CommandOrControl+Shift+G",
    label: "Generate / Stop Answer",
    description:
      "Answer the latest transcript question (or stop streaming) without focusing the copilot.",
    run: (getWindow) =>
      dispatchToRenderer(getWindow, "generate-answer", { reveal: true }),
  },
  {
    action: "generate-summary",
    accelerator: "CommandOrControl+Shift+S",
    label: "Summarize / Stop",
    description:
      "Summarize the live transcript into notes (or stop) without focusing the copilot.",
    run: (getWindow) =>
      dispatchToRenderer(getWindow, "generate-summary", { reveal: true }),
  },
  {
    action: "capture-and-ask",
    accelerator: "CommandOrControl+Shift+1",
    label: "Screenshot & Ask AI",
    description:
      "Capture your screen and attach it to Ask AI (keeps browser focus in stealth/click-through mode).",
    run: (getWindow) => triggerCaptureAndAsk(getWindow),
  },
  {
    action: "toggle-ask-mic",
    accelerator: "CommandOrControl+Shift+M",
    label: "Voice Ask (Start / Send)",
    description:
      "Press once to dictate a question to Ask AI; press again to stop and auto-submit.",
    run: (getWindow) =>
      dispatchToRenderer(getWindow, "toggle-ask-mic", { reveal: true }),
  },
  {
    action: "toggle-transcription",
    accelerator: "CommandOrControl+Shift+L",
    label: "Live Listen (Start / Stop)",
    description:
      "Start or stop live interview audio transcription from anywhere.",
    run: (getWindow) =>
      dispatchToRenderer(getWindow, "toggle-transcription"),
  },
  {
    action: "toggle-visibility",
    accelerator: "CommandOrControl+Shift+H",
    label: "Show / Hide Overlay",
    description:
      "Hide or reveal the copilot window without stealing focus from your browser.",
    run: (getWindow) => {
      const w = getWindow();
      if (w && !w.isDestroyed()) {
        toggleWindowVisibility(w);
      }
    },
  },
  {
    action: "toggle-click-through",
    accelerator: "CommandOrControl+Shift+K",
    label: "Click-Through (Ghost Mode)",
    description:
      "Pass all mouse clicks straight through the copilot to the webpage underneath.",
    run: (getWindow) => {
      const w = getWindow();
      if (w && !w.isDestroyed()) {
        toggleClickThroughMode(w);
      }
    },
  },
  {
    action: "toggle-stealth",
    accelerator: "CommandOrControl+Shift+E",
    label: "Stealth Mode (No Focus)",
    description:
      "Prevent clicking or scrolling the copilot from taking keyboard focus away from your browser.",
    run: (getWindow) => {
      const w = getWindow();
      if (w && !w.isDestroyed()) {
        toggleStealthMode(w);
      }
    },
  },
  {
    action: "scroll-up",
    accelerator: "CommandOrControl+Shift+U",
    label: "Scroll Answer Up",
    description:
      "Scroll the current answer or Ask AI thread up without clicking the overlay.",
    run: (getWindow) => dispatchToRenderer(getWindow, "scroll-up"),
  },
  {
    action: "scroll-down",
    accelerator: "CommandOrControl+Shift+D",
    label: "Scroll Answer Down",
    description:
      "Scroll the current answer or Ask AI thread down without clicking the overlay.",
    run: (getWindow) => dispatchToRenderer(getWindow, "scroll-down"),
  },
];

let shortcutsEnabled = true;
const registeredMap = new Map<GlobalShortcutAction, boolean>();

function buildStatus(): GlobalShortcutsStatus {
  const shortcuts: GlobalShortcutEntry[] = SHORTCUT_SPECS.map((spec) => ({
    action: spec.action,
    accelerator: spec.accelerator,
    label: spec.label,
    description: spec.description,
    registered: shortcutsEnabled ? Boolean(registeredMap.get(spec.action)) : false,
  }));
  return {
    enabled: shortcutsEnabled,
    shortcuts,
  };
}

function broadcastStatus(getWindow: WindowAccessor): void {
  const w = getWindow();
  if (!w || w.isDestroyed()) return;
  w.webContents.send(SHORTCUT_STATUS_CHANNEL, buildStatus());
}

function unregisterAllManaged(): void {
  for (const spec of SHORTCUT_SPECS) {
    if (registeredMap.get(spec.action)) {
      try {
        globalShortcut.unregister(spec.accelerator);
      } catch {
        /* best-effort */
      }
    }
    registeredMap.set(spec.action, false);
  }
}

function applyRegistrations(getWindow: WindowAccessor): GlobalShortcutsStatus {
  unregisterAllManaged();
  if (!shortcutsEnabled) {
    broadcastStatus(getWindow);
    return buildStatus();
  }

  for (const spec of SHORTCUT_SPECS) {
    let ok = false;
    try {
      ok = globalShortcut.register(spec.accelerator, () => {
        spec.run(getWindow);
      });
      if (!ok) {
        console.warn(
          `[shortcuts] Could not register ${spec.accelerator} (${spec.action}) — already in use by another app.`,
        );
      }
    } catch (err) {
      console.warn(
        `[shortcuts] Failed to register ${spec.accelerator} (${spec.action}):`,
        err,
      );
      ok = false;
    }
    registeredMap.set(spec.action, ok);
  }

  const status = buildStatus();
  broadcastStatus(getWindow);
  return status;
}

/** Register global shortcut IPC handlers (call once before window loads). */
export function registerShortcutsIpc(getWindow: WindowAccessor): void {
  ipcMain.handle("shortcuts:get-status", () => buildStatus());

  ipcMain.handle("shortcuts:set-enabled", (_, enabled: boolean) => {
    shortcutsEnabled = Boolean(enabled);
    writeStateValue("globalShortcutsEnabled", shortcutsEnabled);
    return applyRegistrations(getWindow);
  });

  ipcMain.handle("shortcuts:reregister", () => applyRegistrations(getWindow));
}

/** Initialize OS-level global shortcuts once `app.whenReady()` resolves. */
export function initGlobalShortcuts(getWindow: WindowAccessor): void {
  const saved = loadWindowState().globalShortcutsEnabled;
  shortcutsEnabled = saved !== false;
  applyRegistrations(getWindow);
}
