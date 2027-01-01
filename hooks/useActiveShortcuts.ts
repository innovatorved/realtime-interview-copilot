"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatShortcut, useIsMac } from "@/components/ui/Kbd";
import type { GlobalShortcutAction, GlobalShortcutsStatus } from "@/electron";
import {
  acceleratorToKbdKeys,
  DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS,
} from "@/lib/shortcut-recorder";

export interface ActiveShortcutsState {
  /** Active Electron global shortcuts status, or null in web mode / before initial load. */
  status: GlobalShortcutsStatus | null;
  /**
   * True when Electron OS-level global shortcuts are active (or while loading in
   * Electron), meaning renderer-local keydown fallbacks should stay disabled.
   */
  globalShortcutsActive: boolean;
  /** Active Electron accelerator string for an action, falling back to its default. */
  getAccelerator: (action: GlobalShortcutAction) => string;
  /** Active `<Kbd>` key tokens for an action. */
  getKeys: (action: GlobalShortcutAction) => string[];
  /** Platform-formatted shortcut string for tooltips and badges (e.g. `⌥⇧S` / `Alt+Shift+S`). */
  getFormatted: (action: GlobalShortcutAction) => string;
}

/**
 * Subscribe to active OS-level global shortcut bindings from Electron
 * (`getStatus` + `onStatusChanged`), falling back to canonical defaults in
 * web mode or before Electron IPC status resolves.
 */
export function useActiveShortcuts(): ActiveShortcutsState {
  const [status, setStatus] = useState<GlobalShortcutsStatus | null>(null);
  const isMac = useIsMac();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const shortcutsApi = window.electronAPI?.shortcuts;
    if (!shortcutsApi) return;

    let cancelled = false;
    if (typeof shortcutsApi.getStatus === "function") {
      void shortcutsApi
        .getStatus()
        .then((next) => {
          if (!cancelled) {
            setStatus(next);
          }
        })
        .catch(() => {
          // Keep default accelerators if status lookup fails.
        });
    }

    const unsub =
      typeof shortcutsApi.onStatusChanged === "function"
        ? shortcutsApi.onStatusChanged((next) => {
            if (!cancelled) {
              setStatus(next);
            }
          })
        : undefined;

    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);

  const hasElectronShortcuts =
    typeof window !== "undefined" && Boolean(window.electronAPI?.shortcuts);
  const globalShortcutsActive = hasElectronShortcuts
    ? status
      ? status.enabled
      : true
    : false;

  const acceleratorByAction = useMemo(() => {
    const map = new Map<GlobalShortcutAction, string>();
    if (status) {
      for (const entry of status.shortcuts) {
        map.set(entry.action, entry.accelerator);
      }
    }
    return map;
  }, [status]);

  const getAccelerator = useCallback(
    (action: GlobalShortcutAction): string =>
      acceleratorByAction.get(action) ??
      DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS[action],
    [acceleratorByAction],
  );

  const getKeys = useCallback(
    (action: GlobalShortcutAction): string[] =>
      acceleratorToKbdKeys(getAccelerator(action)),
    [getAccelerator],
  );

  const getFormatted = useCallback(
    (action: GlobalShortcutAction): string =>
      formatShortcut(getKeys(action), { isMac }),
    [getKeys, isMac],
  );

  return {
    status,
    globalShortcutsActive,
    getAccelerator,
    getKeys,
    getFormatted,
  };
}
