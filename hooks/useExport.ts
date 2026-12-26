"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { humanizeError } from "@/lib/api-errors";
import { authClient, isApprovedSessionUser } from "@/lib/auth-client";
import { downloadTextFile } from "@/lib/browser-utils";
import {
  formatNotesAsMarkdown,
  formatNotesAsPrintableHtml,
  getLocalNotesByIds,
} from "@/lib/local-notes";
import { ricFetch } from "@/lib/ric-fetch";

export function useExport() {
  const { data: session } = authClient.useSession();
  const cloudEnabled = isApprovedSessionUser(session?.user);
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
        let payloadText = "";
        if (!cloudEnabled) {
          const localNotes = getLocalNotesByIds(noteIds);
          payloadText =
            format === "markdown"
              ? formatNotesAsMarkdown(localNotes)
              : formatNotesAsPrintableHtml(localNotes);
        } else {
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

          payloadText = await res.text();
        }

        if (format === "markdown") {
          downloadTextFile(
            payloadText,
            `interview-notes-${new Date().toISOString().split("T")[0]}.md`,
          );
        } else {
          const blob = new Blob([payloadText], { type: "text/html" });
          const url = URL.createObjectURL(blob);
          const iframe = document.createElement("iframe");
          iframe.setAttribute("sandbox", "allow-same-origin allow-modals");
          iframe.style.position = "fixed";
          iframe.style.right = "0";
          iframe.style.bottom = "0";
          iframe.style.width = "0";
          iframe.style.height = "0";
          iframe.style.border = "0";
          iframe.src = url;

          let cleaned = false;
          let timerId: ReturnType<typeof setTimeout> | null = null;
          const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            if (timerId !== null) clearTimeout(timerId);
            cleanupRef.current.delete(cleanup);
            URL.revokeObjectURL(url);
            iframe.remove();
          };
          cleanupRef.current.add(cleanup);
          // Fallback cleanup if afterprint or onload never fires.
          timerId = setTimeout(cleanup, 60_000);

          iframe.onerror = cleanup;
          iframe.onload = () => {
            try {
              const win = iframe.contentWindow;
              win?.addEventListener("afterprint", cleanup, { once: true });
              win?.focus();
              win?.print();
            } catch {
              // Print may be blocked; the user can still save the .md export.
            }
          };
          document.body.appendChild(iframe);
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
    [cloudEnabled],
  );

  return { isExporting, error, exportNotes };
}
