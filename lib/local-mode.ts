"use client";

import { useEffect, useState } from "react";
import {
  notifyLocalModeChanged,
  onLocalModeChanged,
} from "@/lib/auth-events";

export const LOCAL_MODE_STORAGE_KEY = "ric.localModeEnabled";

/**
 * Runtime flag indicating whether an approved, non-banned cloud session is
 * currently active. Non-React modules (`ricFetch`, `session-tracking`) read
 * this so local BYOK and pending-approval sessions never send Worker telemetry
 * or enter 401/403 redirect loops.
 */
let cloudSyncActive = false;

export function isCloudSyncActive(): boolean {
  return cloudSyncActive;
}

export function setCloudSyncActive(active: boolean): void {
  cloudSyncActive = active;
}

export function isLocalModeEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(LOCAL_MODE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function enableLocalMode(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_MODE_STORAGE_KEY, "1");
  } catch {
    /* ignore storage errors */
  }
  notifyLocalModeChanged();
}

export function disableLocalMode(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LOCAL_MODE_STORAGE_KEY);
  } catch {
    /* ignore storage errors */
  }
  notifyLocalModeChanged();
}

export function useLocalMode(): boolean {
  const [enabled, setEnabled] = useState<boolean>(() => isLocalModeEnabled());

  useEffect(() => {
    const sync = () => setEnabled(isLocalModeEnabled());
    sync();
    const unsub = onLocalModeChanged(sync);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === LOCAL_MODE_STORAGE_KEY) {
        sync();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      unsub();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return enabled;
}
