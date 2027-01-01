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
  DEFAULT_SHORTCUT_SPECS,
  type DefaultShortcutSpec,
} from "./shortcut-specs";
import {
  sanitizeShortcutOverrides,
  validateAndNormalizeAccelerator,
} from "./shortcut-validation";
import {
  isStealthActive,
  nudgeWindowPosition,
  revealWindowInactive,
  setStealthMode,
  toggleStealthMode,
  toggleWindowVisibility,
  WINDOW_NUDGE_STEP_PX,
} from "./window";

type WindowAccessor = () => BrowserWindow | null;

const SHORTCUT_ACTION_CHANNEL = "shortcuts:action";
const SHORTCUT_STATUS_CHANNEL = "shortcuts:status-changed";

interface ShortcutSpec extends DefaultShortcutSpec {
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

const SHORTCUT_RUNNERS: Record<
  GlobalShortcutAction,
  (getWindow: WindowAccessor) => void
> = {
  "generate-answer": (getWindow) =>
    dispatchToRenderer(getWindow, "generate-answer", { reveal: true }),
  "generate-summary": (getWindow) =>
    dispatchToRenderer(getWindow, "generate-summary", { reveal: true }),
  "capture-and-ask": (getWindow) => triggerCaptureAndAsk(getWindow),
  "solve-ask": (getWindow) =>
    dispatchToRenderer(getWindow, "solve-ask", { reveal: true }),
  "clear-ask-screenshots": (getWindow) =>
    dispatchToRenderer(getWindow, "clear-ask-screenshots", { reveal: true }),
  "toggle-ask-mic": (getWindow) =>
    dispatchToRenderer(getWindow, "toggle-ask-mic", { reveal: true }),
  "toggle-transcription": (getWindow) =>
    dispatchToRenderer(getWindow, "toggle-transcription"),
  "toggle-system-audio": (getWindow) =>
    dispatchToRenderer(getWindow, "toggle-system-audio"),
  "toggle-mic-audio": (getWindow) =>
    dispatchToRenderer(getWindow, "toggle-mic-audio"),
  "toggle-read-aloud": (getWindow) =>
    dispatchToRenderer(getWindow, "toggle-read-aloud"),
  "toggle-visibility": (getWindow) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      toggleWindowVisibility(w);
    }
  },
  "toggle-stealth": (getWindow) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      toggleStealthMode(w);
    }
  },
  "scroll-up": (getWindow) => dispatchToRenderer(getWindow, "scroll-up"),
  "scroll-down": (getWindow) => dispatchToRenderer(getWindow, "scroll-down"),
  "move-window-up": (getWindow) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      nudgeWindowPosition(w, 0, -WINDOW_NUDGE_STEP_PX);
    }
  },
  "move-window-down": (getWindow) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      nudgeWindowPosition(w, 0, WINDOW_NUDGE_STEP_PX);
    }
  },
  "move-window-left": (getWindow) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      nudgeWindowPosition(w, -WINDOW_NUDGE_STEP_PX, 0);
    }
  },
  "move-window-right": (getWindow) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      nudgeWindowPosition(w, WINDOW_NUDGE_STEP_PX, 0);
    }
  },
};

/** OS-level global shortcuts intercepted before any browser or webpage sees
 *  the keystroke. None of these steal focus from the active browser tab. */
export const SHORTCUT_SPECS: readonly ShortcutSpec[] =
  DEFAULT_SHORTCUT_SPECS.map((spec) => ({
    ...spec,
    run: SHORTCUT_RUNNERS[spec.action],
  }));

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
