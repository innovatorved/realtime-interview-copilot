/**
 * Local persistence for the live transcript.
 *
 * Keeps a fast synchronous tail in localStorage for instant mount hydration,
 * backed by a larger IndexedDB buffer (`idb-keyval`) so multi-hour sessions
 * survive relaunches cleanly without hitting localStorage's ~5MB ceiling.
 */

import { del, get, set } from "idb-keyval";
import type { TranscriptionSegment } from "@/lib/types";

const STORAGE_KEY = "ric.transcript.v1";
const IDB_STORAGE_KEY = "ric.transcript.idb.v1";
const MAX_PERSISTED_SEGMENTS = 400;
const MAX_IDB_SEGMENTS = 2000;
/** localStorage is shared and small (~5MB); keep our slice well under it. */
const MAX_PERSISTED_BYTES = 1024 * 1024;

function filterValidSegments(parsed: unknown): TranscriptionSegment[] {
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (s): s is TranscriptionSegment =>
      !!s &&
      typeof s === "object" &&
      typeof (s as TranscriptionSegment).id === "string" &&
      typeof (s as TranscriptionSegment).text === "string",
  );
}

/** Load previously persisted finalized segments synchronously from localStorage (oldest first). */
export function loadPersistedSegments(): TranscriptionSegment[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return filterValidSegments(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Load full finalized segment history asynchronously from IndexedDB (falling back to localStorage). */
export async function loadPersistedSegmentsAsync(): Promise<
  TranscriptionSegment[]
> {
  if (typeof window === "undefined") return [];
  try {
    const idbData = await get<unknown>(IDB_STORAGE_KEY);
    const valid = filterValidSegments(idbData);
    if (valid.length > 0) return valid;
  } catch {
    /* fall back to localStorage */
  }
  return loadPersistedSegments();
}

/** Persist the tail of the finalized segments to localStorage + IndexedDB backup. */
export function persistSegments(segments: TranscriptionSegment[]): void {
  if (typeof window === "undefined") return;
  const finals = segments.filter((s) => s.isFinal);
  try {
    let trimmed = finals.slice(-MAX_PERSISTED_SEGMENTS);
    let json = JSON.stringify(trimmed);
    while (json.length > MAX_PERSISTED_BYTES && trimmed.length > 10) {
      trimmed = trimmed.slice(-Math.max(10, Math.floor(trimmed.length * 0.75)));
      json = JSON.stringify(trimmed);
    }
    window.localStorage.setItem(STORAGE_KEY, json);
  } catch {
    /* non-fatal */
  }
  void set(IDB_STORAGE_KEY, finals.slice(-MAX_IDB_SEGMENTS)).catch(() => {
    /* non-fatal IDB backup */
  });
}

export function clearPersistedSegments(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* non-fatal */
  }
  void del(IDB_STORAGE_KEY).catch(() => {
    /* non-fatal */
  });
}

function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

/** Render segments as a Markdown document with timestamped lines. */
export function formatTranscriptMarkdown(
  segments: TranscriptionSegment[],
): string {
  const lines = segments
    .filter((s) => s.text.trim().length > 0)
    .map((s) => `- \`${formatClock(s.startTime)}\` ${s.text.trim()}`);
  const date = new Date();
  const header = `# Transcript\n\nExported ${date.toLocaleString()}\n`;
  return `${header}\n${lines.join("\n")}\n`;
}

/** Download the transcript as a `.md` file (browser only). */
export function downloadTranscriptMarkdown(
  segments: TranscriptionSegment[],
): void {
  if (typeof window === "undefined" || segments.length === 0) return;
  const blob = new Blob([formatTranscriptMarkdown(segments)], {
    type: "text/markdown;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const stamp = new Date()
    .toISOString()
    .slice(0, 16)
    .replace("T", "-")
    .replace(":", "");
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `transcript-${stamp}.md`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
