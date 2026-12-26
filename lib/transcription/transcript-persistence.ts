/**
 * Local persistence for the live transcript.
 *
 * Keeps a fast synchronous tail in localStorage for instant mount hydration,
 * backed by a larger IndexedDB buffer (`idb-keyval`) so multi-hour sessions
 * survive relaunches cleanly without hitting localStorage's ~5MB ceiling.
 */

import { del, get, set } from "idb-keyval";
import { downloadTextFile } from "@/lib/browser-utils";
import { getSegmentSpeakerLabel } from "@/lib/transcription/speakerRoles";
import type { TranscriptionSegment } from "@/lib/types";

const STORAGE_KEY = "ric.transcript.v1";
const IDB_STORAGE_KEY = "ric.transcript.idb.v1";
const MAX_PERSISTED_SEGMENTS = 400;
const MAX_IDB_SEGMENTS = 2000;
/** localStorage is shared and small (~5MB); keep our slice well under it. */
const MAX_PERSISTED_BYTES = 1024 * 1024;
/** Conservative per-segment JSON wrapper overhead (keys, timestamps, speaker, words:[]). */
const ESTIMATED_SEGMENT_OVERHEAD_BYTES = 200;
const DEFAULT_PERSIST_DEBOUNCE_MS = 1000;
const DEFAULT_IDLE_TIMEOUT_MS = 2000;

type PendingIdbOp =
  | { kind: "set"; segments: TranscriptionSegment[] }
  | { kind: "del" };

export interface TranscriptIdbAdapter {
  get: <T>(key: IDBValidKey) => Promise<T | undefined>;
  set: (key: IDBValidKey, value: unknown) => Promise<void>;
  del: (key: IDBValidKey) => Promise<void>;
}

const defaultIdbAdapter: TranscriptIdbAdapter = { get, set, del };
let idbAdapter: TranscriptIdbAdapter = defaultIdbAdapter;

/** @internal Override the IndexedDB adapter in unit tests (pass null to restore default). */
export function setIdbAdapterForTesting(
  adapter: TranscriptIdbAdapter | null,
): void {
  idbAdapter = adapter ?? defaultIdbAdapter;
}

let idbWriteInFlight = false;
let pendingIdbOp: PendingIdbOp | null = null;

function enqueueIdbOp(op: PendingIdbOp): void {
  pendingIdbOp = op;
  if (idbWriteInFlight) return;
  void drainIdbQueue();
}

async function drainIdbQueue(): Promise<void> {
  if (idbWriteInFlight) return;
  idbWriteInFlight = true;
  try {
    while (pendingIdbOp !== null) {
      const next = pendingIdbOp;
      pendingIdbOp = null;
      try {
        if (next.kind === "set") {
          await idbAdapter.set(IDB_STORAGE_KEY, next.segments);
        } else {
          await idbAdapter.del(IDB_STORAGE_KEY);
        }
      } catch {
        /* non-fatal IDB backup */
      }
    }
  } finally {
    idbWriteInFlight = false;
    if (pendingIdbOp !== null) {
      void drainIdbQueue();
    }
  }
}

/** Return a persistence-safe copy with per-word metadata stripped (never mutating input). */
function stripSegmentWords(seg: TranscriptionSegment): TranscriptionSegment {
  if (Array.isArray(seg.words) && seg.words.length === 0) {
    return seg;
  }
  return { ...seg, words: [] };
}

/** Collect up to `maxCount` trailing finalized segments with `words` stripped in one pass. */
function collectCompactFinalSegments(
  segments: readonly TranscriptionSegment[],
  maxCount: number,
): TranscriptionSegment[] {
  const collected: TranscriptionSegment[] = [];
  for (
    let i = segments.length - 1;
    i >= 0 && collected.length < maxCount;
    i--
  ) {
    const seg = segments[i];
    if (seg.isFinal === false) continue;
    collected.push(stripSegmentWords(seg));
  }
  collected.reverse();
  return collected;
}

/**
 * Select the bounded recent tail for synchronous localStorage hydration using a
 * single-pass byte budget so oversized transcripts avoid repeated JSON.stringify loops.
 */
function selectLocalStorageTail(
  compactFinals: readonly TranscriptionSegment[],
): TranscriptionSegment[] {
  const len = compactFinals.length;
  if (len === 0) return [];
  const minStart = Math.max(0, len - MAX_PERSISTED_SEGMENTS);
  let estimatedBytes = 2; // outer JSON array brackets
  let startIdx = len;

  for (let i = len - 1; i >= minStart; i--) {
    const seg = compactFinals[i];
    // Multiply text length by 2 as a conservative upper bound for UTF-8 / JSON escaping.
    const segBytes =
      ESTIMATED_SEGMENT_OVERHEAD_BYTES + seg.id.length + seg.text.length * 2;
    if (estimatedBytes + segBytes > MAX_PERSISTED_BYTES && startIdx < len) {
      break;
    }
    estimatedBytes += segBytes;
    startIdx = i;
  }

  return compactFinals.slice(startIdx);
}

export interface DeferredPersistScheduler {
  markDirtyAndSchedule: () => void;
  flushNow: () => void;
  cancel: () => void;
  hasPendingWork: () => boolean;
}

export interface DeferredPersistSchedulerOptions {
  debounceMs?: number;
  idleTimeoutMs?: number;
}

/**
 * Dirty-triggered debounced persistence scheduler backed by `requestIdleCallback`
 * (with bounded timeout fallback). Zero timers run while idle.
 */
export function createDeferredPersistScheduler(
  onFlush: () => void,
  options?: DeferredPersistSchedulerOptions,
): DeferredPersistScheduler {
  const debounceMs = options?.debounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS;
  const idleTimeoutMs = options?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;

  let dirty = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let idleHandle: number | null = null;

  const clearScheduledHandles = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (
      idleHandle !== null &&
      typeof window !== "undefined" &&
      typeof window.cancelIdleCallback === "function"
    ) {
      window.cancelIdleCallback(idleHandle);
      idleHandle = null;
    }
  };

  const executeFlush = () => {
    clearScheduledHandles();
    if (!dirty) return;
    dirty = false;
    onFlush();
  };

  const scheduleIdleOrFlush = () => {
    debounceTimer = null;
    if (!dirty) return;
    if (
      typeof window !== "undefined" &&
      typeof window.requestIdleCallback === "function"
    ) {
      idleHandle = window.requestIdleCallback(
        () => {
          idleHandle = null;
          executeFlush();
        },
        { timeout: idleTimeoutMs },
      );
    } else {
      executeFlush();
    }
  };

  return {
    markDirtyAndSchedule() {
      dirty = true;
      if (debounceTimer !== null || idleHandle !== null) return;
      debounceTimer = setTimeout(scheduleIdleOrFlush, debounceMs);
    },
    flushNow() {
      executeFlush();
    },
    cancel() {
      dirty = false;
      clearScheduledHandles();
    },
    hasPendingWork() {
      return dirty || debounceTimer !== null || idleHandle !== null;
    },
  };
}

function filterValidSegments(parsed: unknown): TranscriptionSegment[] {
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (s): s is TranscriptionSegment =>
      !!s &&
      typeof s === "object" &&
      typeof (s as TranscriptionSegment).id === "string" &&
      typeof (s as TranscriptionSegment).text === "string" &&
      typeof (s as TranscriptionSegment).startTime === "number" &&
      Number.isFinite((s as TranscriptionSegment).startTime),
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
    const idbData = await idbAdapter.get<unknown>(IDB_STORAGE_KEY);
    const valid = filterValidSegments(idbData);
    if (valid.length > 0) return valid;
  } catch {
    /* fall back to localStorage */
  }
  return loadPersistedSegments();
}

/** Persist the tail of the finalized segments to localStorage + serialized IndexedDB backup. */
export function persistSegments(
  segments: readonly TranscriptionSegment[],
): void {
  if (typeof window === "undefined") return;
  const compactFinals = collectCompactFinalSegments(segments, MAX_IDB_SEGMENTS);
  try {
    const tail = selectLocalStorageTail(compactFinals);
    let json = JSON.stringify(tail);
    if (json.length > MAX_PERSISTED_BYTES && tail.length > 1) {
      const keep = Math.max(
        1,
        Math.floor(((tail.length * MAX_PERSISTED_BYTES) / json.length) * 0.9),
      );
      json = JSON.stringify(tail.slice(-keep));
    }
    window.localStorage.setItem(STORAGE_KEY, json);
  } catch {
    /* non-fatal */
  }
  enqueueIdbOp({ kind: "set", segments: compactFinals });
}

export function clearPersistedSegments(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* non-fatal */
  }
  enqueueIdbOp({ kind: "del" });
}

function formatClock(seconds: number): string {
  const safe = Number.isFinite(seconds) ? seconds : 0;
  const total = Math.max(0, Math.floor(safe));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

/** Render segments as a Markdown document with timestamped lines and speaker prefixes. */
export function formatTranscriptMarkdown(
  segments: TranscriptionSegment[],
): string {
  const lines = segments
    .filter((s) => s.text.trim().length > 0)
    .map((s) => {
      const label = getSegmentSpeakerLabel(s);
      const prefix = label ? `**${label}**: ` : "";
      return `- \`${formatClock(s.startTime)}\` ${prefix}${s.text.trim()}`;
    });
  const date = new Date();
  const header = `# Transcript\n\nExported ${date.toLocaleString()}\n`;
  return `${header}\n${lines.join("\n")}\n`;
}

/** Download the transcript as a `.md` file (browser only). */
export function downloadTranscriptMarkdown(
  segments: TranscriptionSegment[],
): void {
  if (typeof window === "undefined" || segments.length === 0) return;
  const stamp = new Date()
    .toISOString()
    .slice(0, 16)
    .replace("T", "-")
    .replace(":", "");
  downloadTextFile(
    formatTranscriptMarkdown(segments),
    `transcript-${stamp}.md`,
  );
}
