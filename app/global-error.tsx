"use client";

import posthog from "posthog-js";
import { useEffect, useState } from "react";
import { scrubSecrets } from "@/lib/api-errors";
import { copyToClipboard, openExternalUrl } from "@/lib/browser-utils";
import {
  buildGitHubIssueUrl,
  collectDiagnostics,
  formatDiagnosticsReport,
} from "@/lib/diagnostics";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">(
    "idle",
  );

  useEffect(() => {
    const sanitized = new Error(
      scrubSecrets(error.message || "Unexpected error"),
    );
    sanitized.name = error.name || "Error";
    if (error.stack) sanitized.stack = scrubSecrets(error.stack);
    posthog.captureException(sanitized);
  }, [error]);

  const handleCopyDiagnostics = async () => {
    try {
      const snapshot = await collectDiagnostics({ error });
      const report = formatDiagnosticsReport(snapshot);
      const ok = await copyToClipboard(report);
      if (ok) {
        setCopyState("copied");
        window.setTimeout(() => setCopyState("idle"), 2000);
      } else {
        setCopyState("error");
      }
    } catch {
      setCopyState("error");
    }
  };

  const handleReportIssue = async () => {
    const snapshot = await collectDiagnostics({ error }).catch(() => null);
    const url = buildGitHubIssueUrl({
      title: "App crash report",
      error,
      diagnostics: snapshot,
    });
    void openExternalUrl(url);
  };

  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-[#181715] px-4 text-[#ebe9e5] antialiased">
        <div className="w-full max-w-md rounded-xl border border-white/10 bg-[#22201d] p-6 text-center shadow-2xl">
          <h1 className="text-base font-semibold">Something went wrong</h1>
          <p className="mt-2 text-xs text-white/65">
            An unexpected error interrupted the workspace. Your saved keys and
            local notes are safe.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => reset()}
              className="inline-flex h-9 items-center justify-center rounded-md bg-[#3c9a6a] px-4 text-xs font-semibold text-[#0b0906] transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#53a070] cursor-pointer"
            >
              Reload workspace
            </button>
            <button
              type="button"
              onClick={() => void handleCopyDiagnostics()}
              className="inline-flex h-9 items-center justify-center rounded-md border border-white/15 bg-white/5 px-3.5 text-xs font-medium text-[#ebe9e5] transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#53a070] cursor-pointer"
            >
              {copyState === "copied"
                ? "Copied diagnostics"
                : "Copy diagnostics"}
            </button>
            <button
              type="button"
              onClick={() => void handleReportIssue()}
              className="inline-flex h-9 items-center justify-center rounded-md border border-white/15 bg-white/5 px-3.5 text-xs font-medium text-[#ebe9e5] transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#53a070] cursor-pointer"
            >
              Report issue
            </button>
          </div>
          {copyState === "error" && (
            <p role="status" className="mt-2.5 text-[11px] text-[#f87171]">
              Could not copy diagnostics to clipboard.
            </p>
          )}
        </div>
      </body>
    </html>
  );
}
