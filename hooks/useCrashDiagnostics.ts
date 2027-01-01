"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { copyToClipboard, openExternalUrl } from "@/lib/browser-utils";
import {
  buildGitHubIssueUrl,
  collectDiagnostics,
  formatDiagnosticsReport,
} from "@/lib/diagnostics";

export type CrashDiagnosticsCopyState = "idle" | "copied" | "error";

export interface CrashDiagnosticsDeps {
  collectDiagnostics?: typeof collectDiagnostics;
  formatDiagnosticsReport?: typeof formatDiagnosticsReport;
  buildGitHubIssueUrl?: typeof buildGitHubIssueUrl;
  copyToClipboard?: typeof copyToClipboard;
  openExternalUrl?: typeof openExternalUrl;
}

const COPY_RESET_DELAY_MS = 2000;

export function useCrashDiagnostics(
  error: unknown,
  deps?: CrashDiagnosticsDeps,
) {
  const [copyState, setCopyState] = useState<CrashDiagnosticsCopyState>("idle");
  const resetTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const collect = deps?.collectDiagnostics ?? collectDiagnostics;
  const formatReport = deps?.formatDiagnosticsReport ?? formatDiagnosticsReport;
  const buildIssueUrl = deps?.buildGitHubIssueUrl ?? buildGitHubIssueUrl;
  const copy = deps?.copyToClipboard ?? copyToClipboard;
  const openExternal = deps?.openExternalUrl ?? openExternalUrl;

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearResetTimer();
    };
  }, [clearResetTimer]);

  const handleCopyDiagnostics = useCallback(async () => {
    try {
      const snapshot = await collect({ error });
      const report = formatReport(snapshot);
      const ok = await copy(report);
      if (!mountedRef.current) return;
      clearResetTimer();
      if (ok) {
        setCopyState("copied");
        resetTimerRef.current = window.setTimeout(() => {
          resetTimerRef.current = null;
          setCopyState("idle");
        }, COPY_RESET_DELAY_MS);
      } else {
        setCopyState("error");
      }
    } catch {
      if (!mountedRef.current) return;
      clearResetTimer();
      setCopyState("error");
    }
  }, [clearResetTimer, collect, copy, error, formatReport]);

  const handleReportIssue = useCallback(async () => {
    let snapshot: Awaited<ReturnType<typeof collectDiagnostics>> | null = null;
    try {
      snapshot = await collect({ error });
    } catch {
      snapshot = null;
    }
    const url = buildIssueUrl({
      title: "App crash report",
      error,
      diagnostics: snapshot,
    });
    void openExternal(url);
  }, [buildIssueUrl, collect, error, openExternal]);

  return {
    copyState,
    handleCopyDiagnostics,
    handleReportIssue,
  };
}
