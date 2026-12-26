"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { ricFetch } from "@/lib/ric-fetch";
import type { ActiveAnnouncementsResponse, AppAnnouncement } from "@/lib/types";

const DISMISSED_BANNERS_KEY = "interview-copilot-banner-dismissed";
const ackedAnnouncementIds = new Set<string>();

let cachedAppVersion: string | null = null;
async function getClientAppVersion(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  if (cachedAppVersion) return cachedAppVersion;
  const fn = window.electronAPI?.updaterGetVersion;
  if (!fn) return null;
  try {
    const v = await fn();
    if (typeof v === "string" && v.trim()) {
      cachedAppVersion = v.trim();
      return cachedAppVersion;
    }
  } catch {
    /* retry on next refresh */
  }
  return null;
}

interface UseAnnouncementsOptions {
  pollMs?: number;
  enabled?: boolean;
}

interface UseAnnouncementsReturn {
  banners: AppAnnouncement[];
  popups: AppAnnouncement[];
  /** Persistent dismiss (popups). Hits the backend. */
  dismiss: (id: string) => Promise<void>;
  /** Banner: stored locally in localStorage so dismissed banners stay dismissed. */
  dismissBannerLocal: (id: string) => void;
  /** Acknowledge for analytics without dismissing. */
  ack: (id: string) => void;
}

function readDismissedBanners(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(DISMISSED_BANNERS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return new Set(parsed);
    return new Set();
  } catch {
    return new Set();
  }
}

function persistDismissedBanners(set: Set<string>) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      DISMISSED_BANNERS_KEY,
      JSON.stringify([...set]),
    );
  } catch {
    /* ignore */
  }
}

/**
 * Fetches active announcements for the current user and exposes them
 * split by kind. Dismissed banners persist in localStorage; popups
 * persist their dismissal server-side.
 */
export function useAnnouncements(
  opts: UseAnnouncementsOptions = {},
): UseAnnouncementsReturn {
  const { pollMs = 300_000, enabled = true } = opts;
  const [items, setItems] = useState<AppAnnouncement[]>([]);
  const [localBanners, setLocalBanners] = useState<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);
  const pollingHaltedRef = useRef(false);

  useEffect(() => {
    setLocalBanners(readDismissedBanners());
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const appVersion = await getClientAppVersion();
      const params = new URLSearchParams();
      if (appVersion) params.set("appVersion", appVersion);
      const platform =
        typeof window !== "undefined"
          ? window.electronAPI?.platform
          : undefined;
      if (platform) params.set("platform", platform);
      const qs = params.toString();
      const res = await ricFetch(
        `/api/announcements/active${qs ? `?${qs}` : ""}`,
        {
          signal: controller.signal,
        },
      );
      if (res.status === 401 || res.status === 403) {
        setItems([]);
        pollingHaltedRef.current = true;
        return;
      }
      pollingHaltedRef.current = false;
      if (!res.ok) return;
      const data = (await res.json()) as ActiveAnnouncementsResponse;
      setItems(data.announcements ?? []);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") return;
    }
  }, [enabled]);

  const dismiss = useCallback(async (id: string) => {
    setItems((prev) => prev.filter((a) => a.id !== id));
    try {
      await ricFetch(`/api/announcements/${encodeURIComponent(id)}/dismiss`, {
        method: "POST",
      });
    } catch {
      /* swallow — UI is already updated */
    }
  }, []);

  const dismissBannerLocal = useCallback((id: string) => {
    setLocalBanners((prev) => {
      const next = new Set(prev);
      next.add(id);
      persistDismissedBanners(next);
      return next;
    });
  }, []);

  const ack = useCallback((id: string) => {
    if (ackedAnnouncementIds.has(id)) return;
    ackedAnnouncementIds.add(id);
    try {
      trackAnalyticsEvent("announcement_acknowledged", { announcement_id: id });
    } catch {
      /* analytics call — never fail */
    }
  }, []);

  useEffect(() => {
    pollingHaltedRef.current = false;
    void refresh();
    if (!enabled || pollMs <= 0) return;
    const id = window.setInterval(() => {
      if (
        pollingHaltedRef.current ||
        (typeof document !== "undefined" &&
          document.visibilityState === "hidden")
      ) {
        return;
      }
      void refresh();
    }, pollMs);
    const onVisibilityChange = () => {
      if (
        !pollingHaltedRef.current &&
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      ) {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh, pollMs, enabled]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const isElectron =
    typeof window !== "undefined" && Boolean(window.electronAPI);

  const banners = useMemo(
    () =>
      items.filter(
        (a) =>
          a.kind === "banner" &&
          !localBanners.has(a.id) &&
          // Desktop-version-gated update notices don't apply in web browser mode.
          (isElectron || !a.belowAppVersion),
      ),
    [items, localBanners, isElectron],
  );
  const popups = useMemo(
    () =>
      items.filter(
        (a) =>
          a.kind === "popup" &&
          // Desktop-version-gated update notices don't apply in web browser mode.
          (isElectron || !a.belowAppVersion),
      ),
    [items, isElectron],
  );

  return {
    banners,
    popups,
    dismiss,
    dismissBannerLocal,
    ack,
  };
}
