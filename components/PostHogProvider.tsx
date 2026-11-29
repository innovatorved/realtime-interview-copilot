"use client";

import { Suspense, useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import posthog from "posthog-js";
import { authClient } from "@/lib/auth-client";
import { getByokStatus } from "@/lib/byok-local";

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const POSTHOG_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST;

let initialized = false;
let appOpenedCaptured = false;

function isPostHogDebugEnabled(): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  try {
    return window.localStorage.getItem("posthog_debug") === "1";
  } catch {
    return false;
  }
}

function initPostHog(): boolean {
  if (initialized) return true;
  if (typeof window === "undefined") return false;
  if (!POSTHOG_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn(
        "[posthog] NEXT_PUBLIC_POSTHOG_KEY not set — analytics disabled.",
      );
    }
    return false;
  }
  const isFileProtocol = window.location.protocol === "file:";
  posthog.init(POSTHOG_KEY, {
    api_host: POSTHOG_HOST || "https://eu.i.posthog.com",
    person_profiles: "identified_only",
    capture_pageview: false,
    capture_pageleave: false,
    capture_exceptions: true,
    // Explicit capture() calls cover all product events; keep autocapture &
    // session replay off so live interview transcripts/prompts are never scraped.
    autocapture: false,
    disable_session_recording: true,
    // Cookies do not work on Electron's file:// origin.
    persistence: isFileProtocol ? "localStorage" : "localStorage+cookie",
    loaded: (ph) => {
      if (isPostHogDebugEnabled()) ph.debug();
    },
  });
  initialized = true;
  return true;
}

function buildCurrentUrl(url: string): string {
  if (typeof window === "undefined") return url;
  if (window.location.protocol === "file:") {
    return `app://meeting-copilot${url.startsWith("/") ? url : `/${url}`}`;
  }
  return window.location.origin + url;
}

function PostHogPageviewTracker({
  ready,
  versionReady,
}: {
  ready: boolean;
  versionReady: boolean;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (!ready || !versionReady || !pathname) return;
    const qs = searchParams?.toString() ?? "";
    const url = qs.length > 0 ? `${pathname}?${qs}` : pathname;
    posthog.capture("$pageview", {
      $current_url: buildCurrentUrl(url),
      pathname,
    });
  }, [ready, versionReady, pathname, searchParams]);

  return null;
}

function PostHogIdentifyOnSession({ ready }: { ready: boolean }) {
  const { data: session } = authClient.useSession();

  useEffect(() => {
    if (!ready) return;
    const u = session?.user as
      | { id?: string; email?: string; name?: string }
      | undefined;
    const distinctId = u?.id || u?.email;
    if (!distinctId) return;
    posthog.identify(distinctId, {
      email: u?.email,
      name: u?.name,
      user_id: u?.id,
    });
  }, [ready, session]);

  return null;
}

export function PostHogProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(initialized);
  const [versionReady, setVersionReady] = useState(false);

  useEffect(() => {
    if (!initPostHog()) return;
    setReady(true);

    let settled = false;
    const surface = window.electronAPI ? "electron" : "web";
    const platform = window.electronAPI?.platform ?? "web";
    posthog.register({ surface, platform });

    const finish = (appVersion?: string) => {
      if (settled) return;
      settled = true;
      setVersionReady(true);
      if (appOpenedCaptured) return;
      appOpenedCaptured = true;
      void getByokStatus()
        .then((byok) => {
          posthog.capture("app_opened", {
            app_version: appVersion,
            platform,
            surface,
            has_llm_key: Boolean(byok?.openai),
            has_stt_key: Boolean(
              byok?.deepgram || byok?.openaiStt?.effectiveKeyConfigured,
            ),
            stt_provider: byok?.sttProvider ?? null,
          });
        })
        .catch(() => {
          posthog.capture("app_opened", {
            app_version: appVersion,
            platform,
            surface,
          });
        });
    };

    const getVersion = window.electronAPI?.updaterGetVersion;
    if (!getVersion) {
      finish();
      return;
    }

    let resolvedVersion: string | undefined;
    const timeoutId = window.setTimeout(() => finish(resolvedVersion), 300);
    getVersion()
      .then((version) => {
        if (version) {
          resolvedVersion = version;
          posthog.register({ app_version: version });
        }
      })
      .catch(() => {
        /* browser / older preload without updater IPC */
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
        finish(resolvedVersion);
      });
  }, []);

  return (
    <>
      <Suspense fallback={null}>
        <PostHogPageviewTracker ready={ready} versionReady={versionReady} />
      </Suspense>
      <PostHogIdentifyOnSession ready={ready} />
      {children}
    </>
  );
}
