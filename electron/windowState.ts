import { app, screen, BrowserWindow } from "electron";
import * as fs from "fs";
import * as path from "path";

import { resolveSkipTaskbar } from "./stealthPolicy";

export { resolveSkipTaskbar };

/**
 * Persist window geometry and overlay preferences across launches.
 *
 * Stored as JSON in userData so it survives updates without an extra
 * dependency. Bounds are validated against the current displays before
 * being applied — a saved position on a detached monitor must never
 * resurrect the window off-screen.
 */

import type { CaptureDisplayPreference } from "./types";

interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PersistedWindowState {
  bounds?: WindowBounds;
  alwaysOnTop?: boolean;
  visibleOnAllWorkspaces?: boolean;
  skipTaskbar?: boolean;
  micSettingsNudgeAt?: string;
  globalShortcutsEnabled?: boolean;
  captureDisplay?: CaptureDisplayPreference;
  globalShortcutOverrides?: Record<string, string>;
}

/** Generic small-persist helper reused for other launch-once flags
 *  (e.g. mic permission prompts) so we don't grow more files. */
const STATE_FILE = () =>
  path.join(app.getPath("userData"), "window-state.json");

let cachedState: Record<string, unknown> | null = null;

function getCachedState(): Record<string, unknown> {
  if (cachedState !== null) return cachedState;
  try {
    const raw = fs.readFileSync(STATE_FILE(), "utf8");
    const parsed = JSON.parse(raw);
    cachedState =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
  } catch {
    cachedState = {};
  }
  return cachedState;
}

let writeGeneration = 0;

function writeStateFileSync(state: Record<string, unknown>): void {
  try {
    writeGeneration++;
    const merged = { ...getCachedState(), ...state };
    cachedState = merged;
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    const tmp = `${STATE_FILE()}.sync.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), "utf8");
    fs.renameSync(tmp, STATE_FILE());
  } catch {
    /* best-effort persistence */
  }
}

let writeQueue: Promise<void> = Promise.resolve();

function writeStateFileAsync(state: Record<string, unknown>): Promise<void> {
  const gen = ++writeGeneration;
  const merged = { ...getCachedState(), ...state };
  cachedState = merged;
  const payload = JSON.stringify(merged, null, 2);
  writeQueue = writeQueue
    .then(async () => {
      if (gen !== writeGeneration) return;
      const dir = app.getPath("userData");
      await fs.promises.mkdir(dir, { recursive: true });
      const tmp = `${STATE_FILE()}.tmp`;
      await fs.promises.writeFile(tmp, payload, "utf8");
      if (gen !== writeGeneration) return;
      await fs.promises.rename(tmp, STATE_FILE());
    })
    .catch(() => {
      /* best-effort persistence */
    });
  return writeQueue;
}

export function loadWindowState(): PersistedWindowState {
  return getCachedState() as PersistedWindowState;
}

/** Read a namespaced value previously written via `writeStateValue`. */
export function readStateValue<T>(key: string): T | undefined {
  const state = getCachedState();
  return state[key] as T | undefined;
}

export function writeStateValue(key: string, value: unknown): void {
  void writeStateFileAsync({ [key]: value });
}

/** Saved bounds are only usable when they have sane dimensions and meaningful
 *  overlap (>= 100px horizontally and >= 40px vertically) with a current display. */
function boundsAreVisible(bounds: WindowBounds): boolean {
  if (bounds.width < 320 || bounds.height < 240) return false;
  try {
    return screen.getAllDisplays().some((display) => {
      const wa = display.workArea;
      const overlapX =
        Math.min(bounds.x + bounds.width, wa.x + wa.width) -
        Math.max(bounds.x, wa.x);
      const overlapY =
        Math.min(bounds.y + bounds.height, wa.y + wa.height) -
        Math.max(bounds.y, wa.y);
      return overlapX >= 100 && overlapY >= 40;
    });
  } catch {
    return false;
  }
}

export function loadRestoredBounds(): WindowBounds | null {
  const { bounds } = loadWindowState();
  if (
    !bounds ||
    typeof bounds.x !== "number" ||
    typeof bounds.y !== "number" ||
    typeof bounds.width !== "number" ||
    typeof bounds.height !== "number"
  ) {
    return null;
  }
  return boundsAreVisible(bounds) ? bounds : null;
}

let saveTimer: NodeJS.Timeout | null = null;

function scheduleSave(window: BrowserWindow): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistNowAsync(window);
  }, 500);
}

function capturePersistablePatch(
  window: BrowserWindow,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    alwaysOnTop: window.isAlwaysOnTop(),
  };
  // Never persist compact-mode non-resizable strip bounds (e.g. 980x76), or
  // next launch (e.g. signed-out AuthWizard) would open trapped as a sliver.
  const bounds = window.getNormalBounds();
  if (window.isResizable() && bounds.width >= 320 && bounds.height >= 240) {
    patch.bounds = bounds;
  }
  return patch;
}

function persistNowAsync(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  try {
    void writeStateFileAsync(capturePersistablePatch(window));
  } catch {
    /* best-effort persistence */
  }
}

function persistNowSync(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  try {
    writeStateFileSync(capturePersistablePatch(window));
  } catch {
    /* best-effort persistence */
  }
}

/** Track a window and persist its bounds/preferences until closed. */
export function trackWindowState(window: BrowserWindow): void {
  const onChange = () => scheduleSave(window);
  window.on("resize", onChange);
  window.on("move", onChange);
  window.on("close", () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    persistNowSync(window);
  });
}
