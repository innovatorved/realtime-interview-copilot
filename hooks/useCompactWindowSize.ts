"use client";

/** Resize the Electron window whenever compact mode toggles.
 *
 *  Locks resizability while compact so the user can't drag-stretch the
 *  toolbar to full height. Height is computed from visible panels so
 *  output and inline Ask AI aren't clipped below the frame. */

import { useEffect, useRef } from "react";

export const COMPACT_WINDOW_WIDTH_PRESETS = [760, 980, 1180] as const;
export type CompactWindowWidthPreset =
  (typeof COMPACT_WINDOW_WIDTH_PRESETS)[number];
export const COMPACT_WINDOW_WIDTH_DEFAULT: CompactWindowWidthPreset = 980;
const FULL_WINDOW = { width: 1180, height: 640 } as const;

export function resolveCompactWidth(width?: number): CompactWindowWidthPreset {
  if (width === 760 || width === 980 || width === 1180) {
    return width;
  }
  return COMPACT_WINDOW_WIDTH_DEFAULT;
}

/** Toolbar-only idle height (TitleBar 32px + CompactToolbar 41px). */
export const COMPACT_HEIGHT_IDLE = 76;
const COMPACT_HEIGHT_TRANSCRIPT = 280;
const COMPACT_HEIGHT_TICKER_EXTRA = 72;
const COMPACT_HEIGHT_TRANSCRIPT_COLLAPSED_EXTRA = 28;
const COMPACT_HEIGHT_COMPOSER = 160;
const COMPACT_HEIGHT_COMPOSER_IMAGES = 210;
/** Unified compact height whenever output (Copilot, Summarize, or Ask AI) is visible. */
const COMPACT_HEIGHT_OUTPUT_COMPOSER = 460;
const COMPACT_HEIGHT_COMPOSER_EXTRA = 72;
const COMPACT_HEIGHT_COMPOSER_IMAGES_EXTRA = 120;
export const COMPACT_HEIGHT_CONTEXT_EXTRA = 244;
export const COMPACT_HEIGHT_STYLE_TRAY_EXTRA = 128;
export const COMPACT_HEIGHT_ALERT_EXTRA = 56;
export const COMPACT_HEIGHT_ALERT_EXPANDED_EXTRA = 104;
/** Extra height for the floating SessionUndoToast (~46px card + 20px bottom-5 offset + 10px gap). */
export const COMPACT_HEIGHT_UNDO_EXTRA = 76;

export type CompactLayoutState = {
  showContext: boolean;
  showStyleTray?: boolean;
  askMode: boolean;
  hasVisibleOutput: boolean;
  hasTranscript: boolean;
  transcriptCollapsed?: boolean;
  hasAttachedImages: boolean;
  hasAlert?: boolean;
  alertExpanded?: boolean;
  hasPendingUndo?: boolean;
};

/** Derive pixel height from which compact panels are open. */
export function resolveCompactHeight(state: CompactLayoutState): number {
  const {
    showContext,
    showStyleTray = false,
    askMode,
    hasVisibleOutput,
    hasTranscript,
    transcriptCollapsed = false,
    hasAttachedImages,
    hasAlert = false,
    alertExpanded = false,
    hasPendingUndo = false,
  } = state;

  let height = COMPACT_HEIGHT_IDLE;

  if (hasVisibleOutput) {
    height = COMPACT_HEIGHT_OUTPUT_COMPOSER;
    if (hasTranscript) {
      height += transcriptCollapsed
        ? COMPACT_HEIGHT_TRANSCRIPT_COLLAPSED_EXTRA
        : COMPACT_HEIGHT_TICKER_EXTRA;
    }
    if (askMode) {
      height += hasAttachedImages
        ? COMPACT_HEIGHT_COMPOSER_IMAGES_EXTRA
        : COMPACT_HEIGHT_COMPOSER_EXTRA;
    }
  } else if (askMode) {
    height = hasAttachedImages
      ? COMPACT_HEIGHT_COMPOSER_IMAGES
      : COMPACT_HEIGHT_COMPOSER;
    if (hasTranscript) {
      height += transcriptCollapsed
        ? COMPACT_HEIGHT_TRANSCRIPT_COLLAPSED_EXTRA
        : COMPACT_HEIGHT_TICKER_EXTRA;
    }
  } else if (hasTranscript) {
    height = transcriptCollapsed
      ? COMPACT_HEIGHT_IDLE + COMPACT_HEIGHT_TRANSCRIPT_COLLAPSED_EXTRA
      : COMPACT_HEIGHT_TRANSCRIPT;
  }

  if (showContext) {
    height += COMPACT_HEIGHT_CONTEXT_EXTRA;
  }

  if (showStyleTray) {
    height += COMPACT_HEIGHT_STYLE_TRAY_EXTRA;
  }

  if (hasAlert) {
    height += alertExpanded
      ? COMPACT_HEIGHT_ALERT_EXPANDED_EXTRA
      : COMPACT_HEIGHT_ALERT_EXTRA;
  }

  if (hasPendingUndo) {
    height += COMPACT_HEIGHT_UNDO_EXTRA;
  }

  return height;
}

export function useCompactWindowSize(
  compactMode: boolean,
  compactHeight: number,
  compactWidth: number = COMPACT_WINDOW_WIDTH_DEFAULT,
) {
  const wasCompactRef = useRef(false);
  const restoredBoundsRef = useRef<{ width: number; height: number }>({
    width: FULL_WINDOW.width,
    height: FULL_WINDOW.height,
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const api = window.electronAPI;
    if (!api?.windowSetSize) return;
    if (compactMode) {
      if (!wasCompactRef.current) {
        wasCompactRef.current = true;
        // Remember the user's pre-compact window size so exiting compact mode
        // restores their chosen layout instead of resetting to a fixed default.
        const w = window.outerWidth || window.innerWidth;
        const h = window.outerHeight || window.innerHeight;
        if (w >= 640 && h >= 420) {
          restoredBoundsRef.current = {
            width: Math.round(w),
            height: Math.round(h),
          };
        }
        void api.windowSetResizable?.(false)?.catch(() => {});
      }
      const targetWidth = resolveCompactWidth(compactWidth);
      void api.windowSetSize(targetWidth, compactHeight).catch(() => {});
    } else if (wasCompactRef.current) {
      wasCompactRef.current = false;
      const { width, height } = restoredBoundsRef.current;
      void api.windowSetSize(width, height).catch(() => {});
      void api.windowSetResizable?.(true)?.catch(() => {});
    }
  }, [compactMode, compactHeight, compactWidth]);

  useEffect(() => {
    return () => {
      if (!wasCompactRef.current || typeof window === "undefined") return;
      const api = window.electronAPI;
      wasCompactRef.current = false;
      const { width, height } = restoredBoundsRef.current;
      void api?.windowSetSize?.(width, height)?.catch(() => {});
      void api?.windowSetResizable?.(true)?.catch(() => {});
    };
  }, []);
}
