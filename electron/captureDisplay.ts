import type {
  CaptureDisplayPreference,
  DisplayInfo,
  ScreenCaptureTarget,
  ScreenDisplaysState,
} from "./types";

export interface CaptureSourceLike {
  display_id?: string | null;
}

export interface CaptureVerificationMetadata {
  contentProtectionEnabled: boolean;
  capturedDisplayId: number | null;
  overlayDisplayId: number | null;
  capturedOverlayDisplay: boolean;
}

export function normalizeScreenCaptureTarget(
  options: unknown,
): ScreenCaptureTarget {
  if (
    options &&
    typeof options === "object" &&
    "target" in options &&
    (options as { target?: unknown }).target === "overlay"
  ) {
    return "overlay";
  }
  return "preference";
}

export function parseSourceDisplayId(
  displayId: string | null | undefined,
): number | null {
  if (typeof displayId !== "string") return null;
  const trimmed = displayId.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function selectCaptureSource<T extends CaptureSourceLike>(
  sources: readonly T[],
  targetDisplayId: number,
): T | undefined {
  const targetId = String(targetDisplayId);
  return (
    sources.find((s) => String(s.display_id ?? "") === targetId) ??
    sources.find((s) => Boolean(s.display_id)) ??
    sources[0]
  );
}

export function buildCaptureVerificationMetadata(args: {
  sourceDisplayId: string | null | undefined;
  overlayDisplayId: number | null;
  contentProtectionEnabled: boolean;
}): CaptureVerificationMetadata {
  const capturedDisplayId = parseSourceDisplayId(args.sourceDisplayId);
  const overlayDisplayId = args.overlayDisplayId;
  const capturedOverlayDisplay =
    capturedDisplayId !== null &&
    overlayDisplayId !== null &&
    capturedDisplayId === overlayDisplayId;

  return {
    contentProtectionEnabled: Boolean(args.contentProtectionEnabled),
    capturedDisplayId,
    overlayDisplayId,
    capturedOverlayDisplay,
  };
}

export interface DisplayLike {
  id: number;
  label?: string;
  size: { width: number; height: number };
  scaleFactor?: number;
}

const DISPLAY_PREF_RE = /^display:-?\d+$/;

export function isValidCaptureDisplayPreference(
  value: unknown,
): value is CaptureDisplayPreference {
  return (
    value === "cursor" ||
    value === "overlay" ||
    (typeof value === "string" && DISPLAY_PREF_RE.test(value))
  );
}

export function normalizeCaptureDisplayPreference(
  value: unknown,
): CaptureDisplayPreference {
  return isValidCaptureDisplayPreference(value) ? value : "cursor";
}

export function parsePinnedDisplayId(
  preference: CaptureDisplayPreference,
): number | null {
  if (!preference.startsWith("display:")) return null;
  const parsed = Number(preference.slice("display:".length));
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** Resolve which display to capture for a given preference.
 *  - `"cursor"`: display under the cursor (falls back to primary)
 *  - `"overlay"`: display containing the overlay window (falls back to primary)
 *  - `"display:<id>"`: pinned display if still connected, otherwise automatically
 *    falls back to cursor display (then primary) without throwing. */
export function resolveCaptureDisplay<T extends DisplayLike>(args: {
  preference: CaptureDisplayPreference;
  displays: readonly T[];
  cursorDisplay: T | null;
  overlayDisplay: T | null;
  primaryDisplay: T;
}): T {
  const {
    preference,
    displays,
    cursorDisplay,
    overlayDisplay,
    primaryDisplay,
  } = args;

  if (preference === "overlay") {
    return overlayDisplay ?? primaryDisplay;
  }

  const pinnedId = parsePinnedDisplayId(preference);
  if (pinnedId !== null) {
    const matched = displays.find((d) => d.id === pinnedId);
    if (matched) return matched;
    return cursorDisplay ?? primaryDisplay;
  }

  return cursorDisplay ?? primaryDisplay;
}

export function formatDisplayInfo(
  display: DisplayLike,
  index: number,
  primaryDisplayId: number,
  overlayDisplayId: number | null,
): DisplayInfo {
  const isPrimary = display.id === primaryDisplayId;
  const rawLabel =
    typeof display.label === "string" ? display.label.trim() : "";
  const label =
    rawLabel || (isPrimary ? "Primary Display" : `Display ${index + 1}`);
  const scale =
    typeof display.scaleFactor === "number" &&
    Number.isFinite(display.scaleFactor) &&
    display.scaleFactor > 0
      ? display.scaleFactor
      : 1;
  return {
    id: display.id,
    label,
    width: Math.max(1, Math.round(display.size.width * scale)),
    height: Math.max(1, Math.round(display.size.height * scale)),
    isPrimary,
    isOverlayDisplay:
      overlayDisplayId !== null && display.id === overlayDisplayId,
  };
}

export function buildScreenDisplaysState(args: {
  preference: CaptureDisplayPreference;
  displays: readonly DisplayLike[];
  primaryDisplayId: number;
  overlayDisplayId: number | null;
}): ScreenDisplaysState {
  const { preference, displays, primaryDisplayId, overlayDisplayId } = args;
  const formatted = displays.map((d, idx) =>
    formatDisplayInfo(d, idx, primaryDisplayId, overlayDisplayId),
  );
  const pinnedId = parsePinnedDisplayId(preference);
  const effectivePreference: CaptureDisplayPreference =
    pinnedId !== null && !formatted.some((d) => d.id === pinnedId)
      ? "cursor"
      : preference;

  return {
    preference,
    effectivePreference,
    displays: formatted,
  };
}
