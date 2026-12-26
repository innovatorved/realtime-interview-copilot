import { BrowserWindow, globalShortcut, ipcMain } from "electron";

import type {
  GlobalShortcutAction,
  GlobalShortcutEntry,
  GlobalShortcutsStatus,
  GlobalShortcutUpdateResult,
} from "../types";
import { loadWindowState, writeStateValue } from "../windowState";
import { triggerCaptureAndAsk } from "./screen";
import {
  sanitizeShortcutOverrides,
  validateAndNormalizeAccelerator,
} from "./shortcut-validation";
import {
  isStealthActive,
  revealWindowInactive,
  setStealthMode,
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
      "Capture the selected display and attach it to Ask AI (keeps browser focus in no-focus mode).",
    run: (getWindow) => triggerCaptureAndAsk(getWindow),
  },
  {
    action: "solve-ask",
    accelerator: "CommandOrControl+Shift+Enter",
    label: "Solve Screenshots",
    description:
      "Submit queued screenshots to Ask AI (or stop streaming) without unlocking Stealth Lock.",
    run: (getWindow) =>
      dispatchToRenderer(getWindow, "solve-ask", { reveal: true }),
  },
  {
    action: "clear-ask-screenshots",
    accelerator: "CommandOrControl+Shift+Backspace",
    label: "Clear Screenshots",
    description:
      "Clear queued screenshots, or reset the Ask AI thread when no screenshots are queued.",
    run: (getWindow) =>
      dispatchToRenderer(getWindow, "clear-ask-screenshots", { reveal: true }),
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
    run: (getWindow) => dispatchToRenderer(getWindow, "toggle-transcription"),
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
    action: "toggle-stealth",
    accelerator: "CommandOrControl+Shift+E",
    label: "Stealth Lock (Click-Through & No Focus)",
    description:
      "Pass all mouse hovers and clicks straight through to your browser so webpages never detect focus loss. Press again to unlock.",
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

const DEFAULT_ACCELERATORS = new Map<GlobalShortcutAction, string>(
  SHORTCUT_SPECS.map((spec) => [spec.action, spec.accelerator]),
);

let shortcutsEnabled = true;
let isRecording = false;
let shortcutOverrides: Partial<Record<GlobalShortcutAction, string>> = {};
const registeredMap = new Map<GlobalShortcutAction, boolean>();
const registeredAccelerators = new Map<GlobalShortcutAction, string>();

function getSpec(action: GlobalShortcutAction): ShortcutSpec | undefined {
  return SHORTCUT_SPECS.find((spec) => spec.action === action);
}

function getEffectiveAccelerator(spec: ShortcutSpec): string {
  return shortcutOverrides[spec.action] ?? spec.accelerator;
}

function persistOverrides(): void {
  writeStateValue("globalShortcutOverrides", { ...shortcutOverrides });
}

function buildStatus(): GlobalShortcutsStatus {
  const shortcuts: GlobalShortcutEntry[] = SHORTCUT_SPECS.map((spec) => {
    const accelerator = getEffectiveAccelerator(spec);
    return {
      action: spec.action,
      accelerator,
      defaultAccelerator: spec.accelerator,
      isCustom: accelerator !== spec.accelerator,
      label: spec.label,
      description: spec.description,
      registered: shortcutsEnabled
        ? Boolean(registeredMap.get(spec.action))
        : false,
    };
  });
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

function unregisterAllManaged(options?: { preserveStatus?: boolean }): void {
  for (const [, acc] of registeredAccelerators.entries()) {
    try {
      globalShortcut.unregister(acc);
    } catch {
      /* best-effort */
    }
  }
  registeredAccelerators.clear();
  if (!options?.preserveStatus) {
    for (const spec of SHORTCUT_SPECS) {
      registeredMap.set(spec.action, false);
    }
  }
}

function registerSpec(spec: ShortcutSpec, getWindow: WindowAccessor): boolean {
  const accelerator = getEffectiveAccelerator(spec);
  let ok = false;
  try {
    ok = globalShortcut.register(accelerator, () => {
      spec.run(getWindow);
    });
    if (!ok) {
      console.warn(
        `[shortcuts] Could not register ${accelerator} (${spec.action}) — already in use by another app.`,
      );
    }
  } catch (err) {
    console.warn(
      `[shortcuts] Failed to register ${accelerator} (${spec.action}):`,
      err,
    );
    ok = false;
  }
  registeredMap.set(spec.action, ok);
  if (ok) {
    registeredAccelerators.set(spec.action, accelerator);
  } else {
    registeredAccelerators.delete(spec.action);
  }
  return ok;
}

function applyRegistrations(getWindow: WindowAccessor): GlobalShortcutsStatus {
  unregisterAllManaged();
  if (!shortcutsEnabled) {
    broadcastStatus(getWindow);
    return buildStatus();
  }

  for (const spec of SHORTCUT_SPECS) {
    registerSpec(spec, getWindow);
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
    isRecording = false;
    writeStateValue("globalShortcutsEnabled", shortcutsEnabled);
    // Never leave the window click-locked if global shortcuts are disabled.
    if (!shortcutsEnabled && isStealthActive()) {
      const w = getWindow();
      if (w && !w.isDestroyed()) {
        setStealthMode(w, false);
      }
    }
    return applyRegistrations(getWindow);
  });

  ipcMain.handle("shortcuts:reregister", () => {
    isRecording = false;
    return applyRegistrations(getWindow);
  });

  ipcMain.handle("shortcuts:set-recording", (_, recording: boolean) => {
    const next = Boolean(recording);
    if (next === isRecording) return;
    isRecording = next;
    if (isRecording) {
      unregisterAllManaged({ preserveStatus: true });
    } else {
      applyRegistrations(getWindow);
    }
  });

  ipcMain.handle(
    "shortcuts:set",
    (
      _,
      action: GlobalShortcutAction,
      rawAccelerator: string,
    ): GlobalShortcutUpdateResult => {
      const spec = getSpec(action);
      if (!spec) {
        return {
          ok: false,
          error: "Unknown shortcut action.",
          status: buildStatus(),
        };
      }

      const validated = validateAndNormalizeAccelerator(rawAccelerator);
      if (!validated.ok) {
        return {
          ok: false,
          error: validated.error,
          status: buildStatus(),
        };
      }
      const nextAccelerator = validated.accelerator;

      const duplicate = SHORTCUT_SPECS.find(
        (other) =>
          other.action !== action &&
          getEffectiveAccelerator(other).toLowerCase() ===
            nextAccelerator.toLowerCase(),
      );
      if (duplicate) {
        return {
          ok: false,
          error: `Already assigned to "${duplicate.label}".`,
          conflictAction: duplicate.action,
          status: buildStatus(),
        };
      }

      if (!shortcutsEnabled) {
        if (nextAccelerator === spec.accelerator) {
          delete shortcutOverrides[action];
        } else {
          shortcutOverrides[action] = nextAccelerator;
        }
        persistOverrides();
        isRecording = false;
        const status = buildStatus();
        broadcastStatus(getWindow);
        return { ok: true, status };
      }

      const previousRegisteredAcc = registeredAccelerators.get(action);
      if (!isRecording && previousRegisteredAcc) {
        try {
          globalShortcut.unregister(previousRegisteredAcc);
        } catch {
          /* best-effort */
        }
        registeredAccelerators.delete(action);
      }

      let ok = false;
      try {
        ok = globalShortcut.register(nextAccelerator, () => {
          spec.run(getWindow);
        });
      } catch (err) {
        console.warn(
          `[shortcuts] Failed to register ${nextAccelerator} (${action}):`,
          err,
        );
        ok = false;
      }

      if (!ok) {
        // Roll back: restore the previous binding if we are not paused in recording mode.
        if (!isRecording && previousRegisteredAcc) {
          let restored = false;
          try {
            restored = globalShortcut.register(previousRegisteredAcc, () => {
              spec.run(getWindow);
            });
          } catch {
            restored = false;
          }
          registeredMap.set(action, restored);
          if (restored) {
            registeredAccelerators.set(action, previousRegisteredAcc);
          }
        }
        return {
          ok: false,
          error: `${nextAccelerator} is already in use by another application.`,
          status: buildStatus(),
        };
      }

      if (nextAccelerator === spec.accelerator) {
        delete shortcutOverrides[action];
      } else {
        shortcutOverrides[action] = nextAccelerator;
      }
      persistOverrides();
      registeredMap.set(action, true);
      registeredAccelerators.set(action, nextAccelerator);

      if (isRecording) {
        isRecording = false;
        for (const other of SHORTCUT_SPECS) {
          if (other.action !== action) {
            registerSpec(other, getWindow);
          }
        }
      }

      const status = buildStatus();
      broadcastStatus(getWindow);
      return { ok: true, status };
    },
  );

  ipcMain.handle(
    "shortcuts:reset",
    (_, action: GlobalShortcutAction): GlobalShortcutUpdateResult => {
      const spec = getSpec(action);
      if (!spec) {
        return {
          ok: false,
          error: "Unknown shortcut action.",
          status: buildStatus(),
        };
      }

      const duplicate = SHORTCUT_SPECS.find(
        (other) =>
          other.action !== action &&
          getEffectiveAccelerator(other).toLowerCase() ===
            spec.accelerator.toLowerCase(),
      );
      if (duplicate) {
        return {
          ok: false,
          error: `Default shortcut is currently assigned to "${duplicate.label}".`,
          conflictAction: duplicate.action,
          status: buildStatus(),
        };
      }

      delete shortcutOverrides[action];
      persistOverrides();
      isRecording = false;
      const status = applyRegistrations(getWindow);
      return { ok: true, status };
    },
  );

  ipcMain.handle("shortcuts:reset-all", () => {
    shortcutOverrides = {};
    persistOverrides();
    isRecording = false;
    return applyRegistrations(getWindow);
  });
}

/** Initialize OS-level global shortcuts once `app.whenReady()` resolves. */
export function initGlobalShortcuts(getWindow: WindowAccessor): void {
  const saved = loadWindowState();
  shortcutsEnabled = saved.globalShortcutsEnabled !== false;
  shortcutOverrides = sanitizeShortcutOverrides(
    saved.globalShortcutOverrides,
    DEFAULT_ACCELERATORS,
  );
  isRecording = false;
  applyRegistrations(getWindow);
}
