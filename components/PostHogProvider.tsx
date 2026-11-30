"use client";

import { Suspense, useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import posthog from "posthog-js";
import { authClient } from "@/lib/auth-client";
import { identifyAnalyticsUser } from "@/lib/analytics";
import { getByokStatus } from "@/lib/byok-local";

let appOpenedCaptured = false;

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
    const user = session?.user as
      | { id?: string; email?: string; name?: string }
      | undefined;
    if (!user?.id) return;
    identifyAnalyticsUser(user.id, {
      email: user.email,
      name: user.name,
    });
  }, [ready, session]);

  return null;
}

export function PostHogProvider({ children }: { children: React.ReactNode }) {
  const ready = Boolean(
    process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN ||
      process.env.NEXT_PUBLIC_POSTHOG_KEY,
  );
  const [versionReady, setVersionReady] = useState(false);

  useEffect(() => {
    if (!ready) return;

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
  }, [ready]);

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
