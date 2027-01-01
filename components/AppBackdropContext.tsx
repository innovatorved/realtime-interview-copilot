"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

const STORAGE_KEY = "copilot-backdrop-opacity";
const TEXT_SCALE_STORAGE_KEY = "copilot-overlay-text-scale";
const COMPACT_WIDTH_STORAGE_KEY = "copilot-compact-width-preset";

export const OVERLAY_TEXT_SCALE_MIN = 0.85;
export const OVERLAY_TEXT_SCALE_MAX = 1.3;
export const OVERLAY_TEXT_SCALE_STEP = 0.1;
export const OVERLAY_TEXT_SCALE_DEFAULT = 1;

export const COMPACT_WIDTH_PRESETS = [760, 980, 1180] as const;
export type CompactWidthPreset = (typeof COMPACT_WIDTH_PRESETS)[number];
export const COMPACT_WIDTH_DEFAULT: CompactWidthPreset = 980;

function clampBackdropOpacity(value: number): number {
  if (Number.isNaN(value)) {
    return 1;
  }
  return Math.max(0, Math.min(1, value));
}

export function clampOverlayTextScale(value: number): number {
  if (!Number.isFinite(value)) {
    return OVERLAY_TEXT_SCALE_DEFAULT;
  }
  const clamped = Math.max(
    OVERLAY_TEXT_SCALE_MIN,
    Math.min(OVERLAY_TEXT_SCALE_MAX, value),
  );
  return Math.round(clamped * 100) / 100;
}

export function normalizeCompactWidthPreset(value: number): CompactWidthPreset {
  if (value === 760 || value === 980 || value === 1180) {
    return value;
  }
  return COMPACT_WIDTH_DEFAULT;
}

export function getNextCompactWidthPreset(
  current: CompactWidthPreset,
): CompactWidthPreset {
  const index = COMPACT_WIDTH_PRESETS.indexOf(current);
  const nextIndex = (index + 1) % COMPACT_WIDTH_PRESETS.length;
  return COMPACT_WIDTH_PRESETS[nextIndex] ?? COMPACT_WIDTH_DEFAULT;
}

export function getCompactWidthPresetLabel(
  width: CompactWidthPreset,
): "S" | "M" | "L" {
  if (width === 760) return "S";
  if (width === 1180) return "L";
  return "M";
}

type AppBackdropContextValue = {
  /** Opacity of the window fill behind the UI (1 = solid, lower = more desktop visible). */
  backdropOpacity: number;
  setBackdropOpacity: (value: number) => void;
  adjustBackdropOpacity: (delta: number) => void;
  /** Font scale multiplier for compact overlay text (0.85 to 1.3, default 1.0). */
  textScale: number;
  setTextScale: (value: number) => void;
  adjustTextScale: (delta: number) => void;
  /** Compact overlay width preset in pixels (760, 980, or 1180). */
  compactWidthPreset: CompactWidthPreset;
  setCompactWidthPreset: (width: CompactWidthPreset) => void;
  cycleCompactWidthPreset: () => void;
  isElectron: boolean;
};

const AppBackdropContext = createContext<AppBackdropContextValue | null>(null);

export function useAppBackdrop() {
  const ctx = useContext(AppBackdropContext);
  if (!ctx) {
    throw new Error("useAppBackdrop must be used within AppBackdropProvider");
  }
  return ctx;
}

export function AppBackdropProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [backdropOpacity, setBackdropOpacityState] = useState(1);
  const [textScale, setTextScaleState] = useState(OVERLAY_TEXT_SCALE_DEFAULT);
  const [compactWidthPreset, setCompactWidthPresetState] =
    useState<CompactWidthPreset>(COMPACT_WIDTH_DEFAULT);
  const [isElectron, setIsElectron] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const electron = Boolean(window.electronAPI);
    setIsElectron(electron);
    if (electron) {
      const rawOpacity = window.localStorage.getItem(STORAGE_KEY);
      if (rawOpacity !== null) {
        setBackdropOpacityState(
          clampBackdropOpacity(Number.parseFloat(rawOpacity)),
        );
      }
      const rawTextScale = window.localStorage.getItem(TEXT_SCALE_STORAGE_KEY);
      if (rawTextScale !== null) {
        setTextScaleState(
          clampOverlayTextScale(Number.parseFloat(rawTextScale)),
        );
      }
      const rawCompactWidth = window.localStorage.getItem(
        COMPACT_WIDTH_STORAGE_KEY,
      );
      if (rawCompactWidth !== null) {
        setCompactWidthPresetState(
          normalizeCompactWidthPreset(Number.parseInt(rawCompactWidth, 10)),
        );
      }
    }
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    if (isElectron) {
      document.documentElement.style.setProperty(
        "--app-backdrop-opacity",
        String(backdropOpacity),
      );
    } else {
      document.documentElement.style.removeProperty("--app-backdrop-opacity");
    }
  }, [backdropOpacity, isElectron]);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    if (isElectron) {
      document.documentElement.style.setProperty(
        "--overlay-text-scale",
        String(textScale),
      );
    } else {
      document.documentElement.style.removeProperty("--overlay-text-scale");
    }
  }, [textScale, isElectron]);

  const persistIfElectron = useCallback((key: string, next: number) => {
    if (typeof window !== "undefined" && window.electronAPI) {
      window.localStorage.setItem(key, String(next));
    }
  }, []);

  const setBackdropOpacity = useCallback(
    (value: number) => {
      const next = clampBackdropOpacity(value);
      setBackdropOpacityState(next);
      persistIfElectron(STORAGE_KEY, next);
    },
    [persistIfElectron],
  );

  const adjustBackdropOpacity = useCallback(
    (delta: number) => {
      setBackdropOpacityState((prev) => {
        const next = clampBackdropOpacity(prev + delta);
        persistIfElectron(STORAGE_KEY, next);
        return next;
      });
    },
    [persistIfElectron],
  );

  const setTextScale = useCallback(
    (value: number) => {
      const next = clampOverlayTextScale(value);
      setTextScaleState(next);
      persistIfElectron(TEXT_SCALE_STORAGE_KEY, next);
    },
    [persistIfElectron],
  );

  const adjustTextScale = useCallback(
    (delta: number) => {
      setTextScaleState((prev) => {
        const next = clampOverlayTextScale(prev + delta);
        persistIfElectron(TEXT_SCALE_STORAGE_KEY, next);
        return next;
      });
    },
    [persistIfElectron],
  );

  const setCompactWidthPreset = useCallback(
    (width: CompactWidthPreset) => {
      const next = normalizeCompactWidthPreset(width);
      setCompactWidthPresetState(next);
      persistIfElectron(COMPACT_WIDTH_STORAGE_KEY, next);
    },
    [persistIfElectron],
  );

  const cycleCompactWidthPreset = useCallback(() => {
    setCompactWidthPresetState((prev) => {
      const next = getNextCompactWidthPreset(prev);
      persistIfElectron(COMPACT_WIDTH_STORAGE_KEY, next);
      return next;
    });
  }, [persistIfElectron]);

  const value = useMemo(
    () => ({
      backdropOpacity,
      setBackdropOpacity,
      adjustBackdropOpacity,
      textScale,
      setTextScale,
      adjustTextScale,
      compactWidthPreset,
      setCompactWidthPreset,
      cycleCompactWidthPreset,
      isElectron,
    }),
    [
      backdropOpacity,
      setBackdropOpacity,
      adjustBackdropOpacity,
      textScale,
      setTextScale,
      adjustTextScale,
      compactWidthPreset,
      setCompactWidthPreset,
      cycleCompactWidthPreset,
      isElectron,
    ],
  );

  return (
    <AppBackdropContext.Provider value={value}>
      {children}
    </AppBackdropContext.Provider>
  );
}

/** Windows transparent windows skip hit-testing on fully transparent pixels. */
const WIN32_MIN_HIT_ALPHA = 0.01;

/**
 * Renders the actual full-window dark fill behind the UI.
 *
 * Lives as a sibling of the routed content (not inside the provider) so
 * that a parent can pass in a `clipToNavbar` flag for compact mode. In
 * compact mode the navbar strip is dimmed only via `titlebar-chrome` and
 * `app-toolbar` (both tied to `--app-backdrop-opacity`). The output area
 * below stays fully transparent — no separate backdrop layer.
 */

export function AppBackdrop({
  clipToNavbar = false,
}: {
  clipToNavbar?: boolean;
}) {
  const { backdropOpacity, isElectron } = useAppBackdrop();

  if (clipToNavbar) {
    return null;
  }

  const isWin32 =
    typeof window !== "undefined" && window.electronAPI?.platform === "win32";
  const fillAlpha =
    isWin32 && isElectron
      ? Math.max(backdropOpacity, WIN32_MIN_HIT_ALPHA)
      : backdropOpacity;

  return (
    <div
      aria-hidden
      className="fixed left-0 right-0 top-0 -z-10 pointer-events-auto transition-[background-color,height] duration-200 ease-out"
      style={{
        height: "100%",
        backgroundColor: `rgba(9, 9, 11, ${fillAlpha})`,
      }}
    />
  );
}
