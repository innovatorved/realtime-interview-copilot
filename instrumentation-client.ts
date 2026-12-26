import posthog, { type PostHogConfig } from "posthog-js";

const token =
  process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN ||
  process.env.NEXT_PUBLIC_POSTHOG_KEY;
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://eu.i.posthog.com";

export function buildPostHogInitOptions(
  apiHost: string,
  isFileProtocol: boolean,
): Partial<PostHogConfig> {
  return {
    api_host: apiHost,
    ui_host: apiHost.replace(".i.posthog.com", ".posthog.com"),
    defaults: "2026-08-30",
    // PostHogProvider tracks normalized $pageview events (with app:// URLs on
    // Electron file:// and after app_version registration) to avoid duplicates.
    capture_pageview: false,
    capture_pageleave: true,
    capture_exceptions: true,
    // Never record live transcripts, custom prompts, or generated AI answers.
    disable_session_recording: true,
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: "*",
    },
    // Cookies do not work on Electron's packaged file:// origin.
    persistence: isFileProtocol ? "localStorage" : "localStorage+cookie",
    debug: process.env.NODE_ENV === "development",
  };
}

if (token && host) {
  const isFileProtocol =
    typeof window !== "undefined" && window.location.protocol === "file:";

  posthog.init(token, buildPostHogInitOptions(host, isFileProtocol));
} else if (process.env.NODE_ENV === "development") {
  console.error(
    new Error(
      "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN (or NEXT_PUBLIC_POSTHOG_KEY) required by PostHog is missing or un-configured, this causes events to be silently missed.",
    ),
  );
}
