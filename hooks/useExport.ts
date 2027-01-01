"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { humanizeError } from "@/lib/api-errors";
import { downloadTextFile } from "@/lib/browser-utils";
import {
  exportArchivedSessions,
  printHtmlInSandboxedIframe,
} from "@/lib/history/session-export";
import type { ArchivedSessionSnapshot } from "@/lib/interview-memory";
import { ricFetch } from "@/lib/ric-fetch";

export function useExport() {
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const exportingRef = useRef(false);
  const cleanupRef = useRef<Set<() => void>>(new Set());

  useEffect(() => {
    const cleanups = cleanupRef.current;
    return () => {
      for (const fn of cleanups) fn();
      cleanups.clear();
    };
  }, []);

  const exportNotes = useCallback(
    async (format: "markdown" | "pdf", noteIds?: string[]) => {
      if (exportingRef.current) return;
      exportingRef.current = true;
      setIsExporting(true);
      setError(null);

      try {
        const res = await ricFetch("/api/export", {
          method: "POST",
          body: JSON.stringify({ format, noteIds }),
        });

        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const data = (await res.json()) as { error?: string };
            if (data?.error) detail = data.error;
          } catch {
            /* non-JSON */
          }
          throw new Error(detail);
        }

        if (format === "markdown") {
          const text = await res.text();
          downloadTextFile(
            text,
            `interview-notes-${new Date().toISOString().split("T")[0]}.md`,
          );
        } else {
          const html = await res.text();
          printHtmlInSandboxedIframe(html, {
            onRegisterCleanup: (cleanup) => cleanupRef.current.add(cleanup),
            onUnregisterCleanup: (cleanup) =>
              cleanupRef.current.delete(cleanup),
          });
        }
        trackAnalyticsEvent("notes_exported", {
          format,
          filtered: Boolean(noteIds && noteIds.length > 0),
          status: "ok",
        });
      } catch (err: unknown) {
        trackAnalyticsEvent("notes_exported", {
          format,
          filtered: Boolean(noteIds && noteIds.length > 0),
          status: "error",
        });
        setError(humanizeError(err));
      } finally {
        exportingRef.current = false;
        setIsExporting(false);
      }
    },
    [],
  );

  const exportSessions = useCallback(
    async (
      format: "markdown" | "pdf",
      sessions: readonly ArchivedSessionSnapshot[],
    ) => {
      if (exportingRef.current || sessions.length === 0) return;
      exportingRef.current = true;
      setIsExporting(true);
      setError(null);

      try {
        const exported = exportArchivedSessions(format, sessions, {
          onRegisterCleanup: (cleanup) => cleanupRef.current.add(cleanup),
          onUnregisterCleanup: (cleanup) => cleanupRef.current.delete(cleanup),
        });
        if (!exported) return;

        trackAnalyticsEvent("sessions_exported", {
          format,
          session_count: sessions.length,
          status: "ok",
        });
      } catch (err: unknown) {
        trackAnalyticsEvent("sessions_exported", {
          format,
          session_count: sessions.length,
          status: "error",
        });
        setError(humanizeError(err));
      } finally {
        exportingRef.current = false;
        setIsExporting(false);
      }
    },
    [],
  );

  const clearError = useCallback(() => setError(null), []);

  return { isExporting, error, clearError, exportNotes, exportSessions };
}
