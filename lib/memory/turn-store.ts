/** IndexedDB persistence for completed Copilot Q&A/Summarizer turns and archived session snapshots. */

import { del, get, set } from "idb-keyval";
import type { TranscriptionSegment } from "@/lib/types";

export interface CopilotTurn {
  id: string;
  question: string;
  answer: string;
  createdAt: number;
  sessionId?: string;
  kind?: "copilot" | "summarizer";
}

export interface ArchivedAskMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  images?: string[];
  ts: number;
}

interface DebriefFollowUpItem {
  text: string;
  checked?: boolean;
}

export interface SessionDebrief {
  keyMoments: string[];
  strengths: string[];
  gaps: string[];
  followUpItems: DebriefFollowUpItem[];
  rawMarkdown?: string;
  generatedAt: number;
}

export type ArchiveReason = "new-session" | "clear-transcript" | "manual";

export interface ArchivedSessionSnapshot {
  id: string;
  title: string;
  archivedAt: number;
  reason: ArchiveReason;
  segments: TranscriptionSegment[];
  turns: CopilotTurn[];
  askMessages: ArchivedAskMessage[];
  completion: string;
  focusedQuestion?: string;
  answerCursorIndex?: number;
  debrief?: SessionDebrief | null;
}

interface SessionSnapshotInput {
  id?: string;
  title?: string;
  archivedAt?: number;
  reason?: ArchiveReason;
  segments: readonly TranscriptionSegment[];
  turns: readonly CopilotTurn[];
  askMessages: readonly ArchivedAskMessage[];
  completion: string;
  focusedQuestion?: string;
  answerCursorIndex?: number;
  debrief?: SessionDebrief | null;
}

export interface SessionStorageAdapter {
  get: <T>(key: string) => Promise<T | undefined>;
  set: (key: string, value: unknown) => Promise<void>;
  del: (key: string) => Promise<void>;
}

interface ArchiveSaveResult {
  ok: boolean;
  sessions: ArchivedSessionSnapshot[];
  error?: unknown;
}

export const SESSION_UNDO_WINDOW_MS = 8_000;
export const SESSION_UNDO_EXTEND_MS = SESSION_UNDO_WINDOW_MS * 10;

const TURN_STORE_PREFIX = "ric.turns.v1.";
const ARCHIVED_SESSIONS_KEY = "ric.sessions.archive.v1";
const MAX_PERSISTED_TURNS = 200;
const MAX_ARCHIVED_SESSIONS = 50;
const MAX_ARCHIVED_SEGMENTS = 2000;
const MAX_ARCHIVED_ASK_MESSAGES = 40;

const defaultStorageAdapter: SessionStorageAdapter = {
  get: <T>(key: string) => get<T>(key),
  set: (key: string, value: unknown) => set(key, value),
  del: (key: string) => del(key),
};

function canUseDefaultStorage(storage?: SessionStorageAdapter): boolean {
  return Boolean(storage) || typeof window !== "undefined";
}

function makeArchiveId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function turnStorageKey(sessionId: string): string {
  return `${TURN_STORE_PREFIX}${sessionId || "default"}`;
}

export async function loadPersistedTurns(
  sessionId: string,
): Promise<CopilotTurn[]> {
  if (typeof window === "undefined") return [];
  try {
    const raw = await get<unknown>(turnStorageKey(sessionId));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (t): t is CopilotTurn =>
          !!t &&
          typeof t === "object" &&
          typeof (t as CopilotTurn).id === "string" &&
          typeof (t as CopilotTurn).question === "string" &&
          typeof (t as CopilotTurn).answer === "string" &&
          typeof (t as CopilotTurn).createdAt === "number",
      )
      .slice(-MAX_PERSISTED_TURNS);
  } catch {
    return [];
  }
}

export async function persistTurns(
  sessionId: string,
  turns: CopilotTurn[],
): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    await set(turnStorageKey(sessionId), turns.slice(-MAX_PERSISTED_TURNS));
  } catch {
    /* non-fatal IDB failure */
  }
}

export async function clearPersistedTurns(sessionId: string): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    await del(turnStorageKey(sessionId));
  } catch {
    /* non-fatal IDB failure */
  }
}

/** Returns true when the active session contains any user/interview data worth archiving. */
export function hasSessionSnapshotData(
  input: Pick<
    SessionSnapshotInput,
    "segments" | "turns" | "askMessages" | "completion"
  >,
): boolean {
  if (input.segments.some((s) => s.text.trim().length > 0)) return true;
  if (input.turns.length > 0) return true;
  if (
    input.askMessages.some(
      (m) => m.text.trim().length > 0 || (m.images?.length ?? 0) > 0,
    )
  ) {
    return true;
  }
  if (input.completion.trim().length > 0) return true;
  return false;
}

function deriveSessionTitle(input: SessionSnapshotInput): string {
  const explicit = input.title?.trim();
  if (explicit) return explicit;

  const firstQa = input.turns.find(
    (t) => t.kind !== "summarizer" && t.question.trim().length > 0,
  );
  const firstAsk = input.askMessages.find(
    (m) => m.role === "user" && m.text.trim().length > 0,
  );
  const firstSegment = input.segments.find((s) => s.text.trim().length > 0);
  const firstCompletionLine = input.completion
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .find(Boolean);

  const raw =
    firstQa?.question ??
    firstAsk?.text ??
    firstSegment?.text ??
    firstCompletionLine ??
    "";
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) {
    const d = new Date(input.archivedAt ?? Date.now());
    const timeLabel = Number.isNaN(d.getTime())
      ? ""
      : ` · ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
    return `Interview Session${timeLabel}`;
  }
  return cleaned.length > 72 ? `${cleaned.slice(0, 71).trimEnd()}…` : cleaned;
}

function normalizeAskMessages(
  messages: readonly ArchivedAskMessage[],
): ArchivedAskMessage[] {
  return messages
    .filter(
      (m): m is ArchivedAskMessage =>
        !!m &&
        typeof m === "object" &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.text === "string",
    )
    .map((m) => {
      const images = Array.isArray(m.images)
        ? m.images.filter((img): img is string => typeof img === "string")
        : undefined;
      return {
        id: typeof m.id === "string" && m.id ? m.id : makeArchiveId(),
        role: m.role,
        text: m.text,
        ...(images && images.length > 0 ? { images } : {}),
        ts:
          typeof m.ts === "number" && Number.isFinite(m.ts) ? m.ts : Date.now(),
      };
    })
    .slice(-MAX_ARCHIVED_ASK_MESSAGES);
}

function normalizeSegments(
  segments: readonly TranscriptionSegment[],
): TranscriptionSegment[] {
  return segments
    .filter(
      (s): s is TranscriptionSegment =>
        !!s &&
        typeof s === "object" &&
        typeof s.id === "string" &&
        typeof s.text === "string" &&
        typeof s.startTime === "number" &&
        Number.isFinite(s.startTime),
    )
    .map((s) => ({
      ...s,
      words: Array.isArray(s.words) ? s.words.map((w) => ({ ...w })) : [],
    }))
    .slice(-MAX_ARCHIVED_SEGMENTS);
}

function normalizeTurns(turns: readonly CopilotTurn[]): CopilotTurn[] {
  return turns
    .filter(
      (t): t is CopilotTurn =>
        !!t &&
        typeof t === "object" &&
        typeof t.id === "string" &&
        typeof t.question === "string" &&
        typeof t.answer === "string" &&
        typeof t.createdAt === "number",
    )
    .map((t) => ({ ...t }))
    .slice(-MAX_PERSISTED_TURNS);
}

function normalizeDebrief(raw: unknown): SessionDebrief | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<SessionDebrief>;
  const strList = (v: unknown): string[] =>
    Array.isArray(v)
      ? v
          .filter((item): item is string => typeof item === "string")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const followUpItems: DebriefFollowUpItem[] = Array.isArray(obj.followUpItems)
    ? obj.followUpItems
        .filter(
          (item): item is DebriefFollowUpItem =>
            !!item &&
            typeof item === "object" &&
            typeof (item as DebriefFollowUpItem).text === "string" &&
            (item as DebriefFollowUpItem).text.trim().length > 0,
        )
        .map((item) => ({
          text: item.text.trim(),
          checked: Boolean(item.checked),
        }))
    : [];

  return {
    keyMoments: strList(obj.keyMoments),
    strengths: strList(obj.strengths),
    gaps: strList(obj.gaps),
    followUpItems,
    rawMarkdown:
      typeof obj.rawMarkdown === "string" ? obj.rawMarkdown : undefined,
    generatedAt:
      typeof obj.generatedAt === "number" && Number.isFinite(obj.generatedAt)
        ? obj.generatedAt
        : Date.now(),
  };
}

/** Build a normalized archived session snapshot, or return null if the session is empty. */
export function createSessionSnapshot(
  input: SessionSnapshotInput,
): ArchivedSessionSnapshot | null {
  if (!hasSessionSnapshotData(input)) return null;
  const archivedAt = input.archivedAt ?? Date.now();
  return {
    id: input.id ?? makeArchiveId(),
    title: deriveSessionTitle({ ...input, archivedAt }),
    archivedAt,
    reason: input.reason ?? "new-session",
    segments: normalizeSegments(input.segments),
    turns: normalizeTurns(input.turns),
    askMessages: normalizeAskMessages(input.askMessages),
    completion: input.completion,
    focusedQuestion: input.focusedQuestion || undefined,
    answerCursorIndex:
      typeof input.answerCursorIndex === "number"
        ? input.answerCursorIndex
        : undefined,
    debrief: input.debrief ? normalizeDebrief(input.debrief) : null,
  };
}

export function serializeSessionSnapshot(
  snapshot: ArchivedSessionSnapshot,
): string {
  return JSON.stringify(snapshot);
}

export function deserializeSessionSnapshot(
  raw: unknown,
): ArchivedSessionSnapshot | null {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Partial<ArchivedSessionSnapshot>;
  if (typeof obj.id !== "string" || !obj.id) return null;
  const archivedAt =
    typeof obj.archivedAt === "number" && Number.isFinite(obj.archivedAt)
      ? obj.archivedAt
      : Date.now();
  const reason: ArchiveReason =
    obj.reason === "clear-transcript" || obj.reason === "manual"
      ? obj.reason
      : "new-session";

  return {
    id: obj.id,
    title:
      typeof obj.title === "string" && obj.title.trim()
        ? obj.title.trim()
        : "Interview Session",
    archivedAt,
    reason,
    segments: Array.isArray(obj.segments)
      ? normalizeSegments(obj.segments)
      : [],
    turns: Array.isArray(obj.turns) ? normalizeTurns(obj.turns) : [],
    askMessages: Array.isArray(obj.askMessages)
      ? normalizeAskMessages(obj.askMessages)
      : [],
    completion: typeof obj.completion === "string" ? obj.completion : "",
    focusedQuestion:
      typeof obj.focusedQuestion === "string" && obj.focusedQuestion.trim()
        ? obj.focusedQuestion
        : undefined,
    answerCursorIndex:
      typeof obj.answerCursorIndex === "number" &&
      Number.isFinite(obj.answerCursorIndex)
        ? obj.answerCursorIndex
        : undefined,
    debrief: normalizeDebrief(obj.debrief),
  };
}

export async function loadArchivedSessions(
  storage?: SessionStorageAdapter,
): Promise<ArchivedSessionSnapshot[]> {
  if (!canUseDefaultStorage(storage)) return [];
  const adapter = storage ?? defaultStorageAdapter;
  try {
    const raw = await adapter.get<unknown>(ARCHIVED_SESSIONS_KEY);
    if (!Array.isArray(raw)) return [];
    const list: ArchivedSessionSnapshot[] = [];
    for (const item of raw) {
      const normalized = deserializeSessionSnapshot(item);
      if (normalized) list.push(normalized);
    }
    list.sort((a, b) => b.archivedAt - a.archivedAt);
    return list.slice(0, MAX_ARCHIVED_SESSIONS);
  } catch {
    return [];
  }
}

export async function saveArchivedSession(
  snapshot: ArchivedSessionSnapshot,
  storage?: SessionStorageAdapter,
): Promise<ArchiveSaveResult> {
  const existing = await loadArchivedSessions(storage);
  const next = [
    snapshot,
    ...existing.filter((item) => item.id !== snapshot.id),
  ].slice(0, MAX_ARCHIVED_SESSIONS);

  if (!canUseDefaultStorage(storage)) {
    return {
      ok: false,
      sessions: next,
      error: new Error("Storage unavailable"),
    };
  }
  const adapter = storage ?? defaultStorageAdapter;
  try {
    await adapter.set(ARCHIVED_SESSIONS_KEY, next);
    return { ok: true, sessions: next };
  } catch (error) {
    return { ok: false, sessions: existing, error };
  }
}

export async function updateArchivedSession(
  id: string,
  patch: Partial<Pick<ArchivedSessionSnapshot, "title" | "debrief">>,
  storage?: SessionStorageAdapter,
): Promise<ArchiveSaveResult> {
  const existing = await loadArchivedSessions(storage);
  const next = existing.map((item) =>
    item.id === id
      ? {
          ...item,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.debrief !== undefined ? { debrief: patch.debrief } : {}),
        }
      : item,
  );
  if (!canUseDefaultStorage(storage)) {
    return {
      ok: false,
      sessions: next,
      error: new Error("Storage unavailable"),
    };
  }
  const adapter = storage ?? defaultStorageAdapter;
  try {
    await adapter.set(ARCHIVED_SESSIONS_KEY, next);
    return { ok: true, sessions: next };
  } catch (error) {
    return { ok: false, sessions: existing, error };
  }
}

export async function deleteArchivedSession(
  id: string,
  storage?: SessionStorageAdapter,
): Promise<ArchiveSaveResult> {
  const existing = await loadArchivedSessions(storage);
  const next = existing.filter((item) => item.id !== id);
  if (!canUseDefaultStorage(storage)) {
    return {
      ok: false,
      sessions: next,
      error: new Error("Storage unavailable"),
    };
  }
  const adapter = storage ?? defaultStorageAdapter;
  try {
    await adapter.set(ARCHIVED_SESSIONS_KEY, next);
    return { ok: true, sessions: next };
  } catch (error) {
    return { ok: false, sessions: existing, error };
  }
}

/** Parse structured debrief markdown into Key Moments, Strengths, Gaps, and Follow-Up Items. */
export function parseDebriefMarkdown(
  markdown: string,
  generatedAt = Date.now(),
): SessionDebrief {
  const keyMoments: string[] = [];
  const strengths: string[] = [];
  const gaps: string[] = [];
  const followUpItems: DebriefFollowUpItem[] = [];

  type Section = "keyMoments" | "strengths" | "gaps" | "followUpItems" | null;
  let current: Section = null;

  const lines = markdown.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const headingMatch = trimmed.match(/^(?:#{1,4}\s+|\*\*)(.+?)(?:\*\*)?:?$/);
    if (headingMatch) {
      const heading = headingMatch[1].toLowerCase().trim();
      if (
        heading.includes("key moment") ||
        heading.includes("overview") ||
        heading.includes("highlight")
      ) {
        current = "keyMoments";
        continue;
      }
      if (heading.includes("strength") || heading.includes("went well")) {
        current = "strengths";
        continue;
      }
      if (
        heading.includes("gap") ||
        heading.includes("improve") ||
        heading.includes("weakness") ||
        heading.includes("risk")
      ) {
        current = "gaps";
        continue;
      }
      if (
        heading.includes("follow-up") ||
        heading.includes("follow up") ||
        heading.includes("next step") ||
        heading.includes("action item")
      ) {
        current = "followUpItems";
        continue;
      }
    }

    if (!current) continue;

    const checkboxMatch = trimmed.match(/^[-*+]\s+\[([ xX])\]\s+(.+)$/);
    if (checkboxMatch) {
      const checked = checkboxMatch[1].toLowerCase() === "x";
      const text = checkboxMatch[2].trim();
      if (current === "followUpItems") {
        followUpItems.push({ text, checked });
      } else if (current === "keyMoments") {
        keyMoments.push(text);
      } else if (current === "strengths") {
        strengths.push(text);
      } else {
        gaps.push(text);
      }
      continue;
    }

    const bulletMatch = trimmed.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
    const content = bulletMatch ? bulletMatch[1].trim() : trimmed;
    if (!content) continue;

    if (current === "keyMoments") keyMoments.push(content);
    else if (current === "strengths") strengths.push(content);
    else if (current === "gaps") gaps.push(content);
    else if (current === "followUpItems") {
      followUpItems.push({ text: content, checked: false });
    }
  }

  // Fallback: if the model returned free-form prose without our headings, put non-empty lines under Key Moments.
  if (
    keyMoments.length === 0 &&
    strengths.length === 0 &&
    gaps.length === 0 &&
    followUpItems.length === 0
  ) {
    const fallbackLines = lines
      .map((l) => l.replace(/^[-*+#\s]+/, "").trim())
      .filter(Boolean)
      .slice(0, 6);
    keyMoments.push(...fallbackLines);
  }

  return {
    keyMoments,
    strengths,
    gaps,
    followUpItems,
    rawMarkdown: markdown,
    generatedAt,
  };
}

export interface PendingUndoRecord {
  snapshot: ArchivedSessionSnapshot;
  scope: "full" | "transcript-only";
  expiresAt: number;
  windowMs: number;
  remainingMs: number;
  paused: boolean;
  timeoutDisabled: boolean;
  persistedToArchive: boolean;
}

export interface UndoRollbackManager {
  schedule: (
    snapshot: ArchivedSessionSnapshot,
    options: {
      scope: "full" | "transcript-only";
      persistedToArchive: boolean;
      windowMs?: number;
      onExpire?: (expired: PendingUndoRecord) => void;
    },
  ) => PendingUndoRecord;
  pause: () => PendingUndoRecord | null;
  resume: () => PendingUndoRecord | null;
  extend: (additionalMs?: number) => PendingUndoRecord | null;
  disableTimeout: () => PendingUndoRecord | null;
  undo: () => PendingUndoRecord | null;
  dismiss: () => void;
  getPending: () => PendingUndoRecord | null;
}

/** Deterministic 8-second rollback controller for safe session resets. */
export function createUndoRollbackManager(
  now: () => number = () => Date.now(),
  scheduleTimeout: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout> = setTimeout,
  cancelTimeout: (id: ReturnType<typeof setTimeout>) => void = clearTimeout,
): UndoRollbackManager {
  let pending: PendingUndoRecord | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let currentOnExpire: ((expired: PendingUndoRecord) => void) | undefined;

  const clearTimer = () => {
    if (timer !== null) {
      cancelTimeout(timer);
      timer = null;
    }
  };

  const armTimer = (record: PendingUndoRecord, delayMs: number) => {
    clearTimer();
    timer = scheduleTimeout(() => {
      if (pending === record) {
        const expired = pending;
        const onExpire = currentOnExpire;
        pending = null;
        timer = null;
        currentOnExpire = undefined;
        onExpire?.(expired);
      }
    }, delayMs);
  };

  const isExpired = (record: PendingUndoRecord) =>
    !record.paused && !record.timeoutDisabled && now() > record.expiresAt;

  return {
    schedule(
      snapshot,
      {
        scope,
        persistedToArchive,
        windowMs = SESSION_UNDO_WINDOW_MS,
        onExpire,
      },
    ) {
      clearTimer();
      currentOnExpire = onExpire;
      const record: PendingUndoRecord = {
        snapshot,
        scope,
        expiresAt: now() + windowMs,
        windowMs,
        remainingMs: windowMs,
        paused: false,
        timeoutDisabled: false,
        persistedToArchive,
      };
      pending = record;
      armTimer(record, windowMs);
      return record;
    },
    pause() {
      if (!pending) return null;
      if (pending.paused || pending.timeoutDisabled) return pending;
      if (isExpired(pending)) {
        const expired = pending;
        const onExpire = currentOnExpire;
        clearTimer();
        pending = null;
        currentOnExpire = undefined;
        onExpire?.(expired);
        return null;
      }
      const remaining = Math.max(0, pending.expiresAt - now());
      clearTimer();
      const updated: PendingUndoRecord = {
        ...pending,
        remainingMs: remaining,
        expiresAt: now() + remaining,
        paused: true,
      };
      pending = updated;
      return updated;
    },
    resume() {
      if (!pending) return null;
      if (pending.timeoutDisabled || !pending.paused) return pending;
      const remaining = Math.max(0, pending.remainingMs);
      if (remaining <= 0) {
        const expired = pending;
        const onExpire = currentOnExpire;
        clearTimer();
        pending = null;
        currentOnExpire = undefined;
        onExpire?.(expired);
        return null;
      }
      const updated: PendingUndoRecord = {
        ...pending,
        expiresAt: now() + remaining,
        remainingMs: remaining,
        paused: false,
      };
      pending = updated;
      armTimer(updated, remaining);
      return updated;
    },
    extend(additionalMs = SESSION_UNDO_EXTEND_MS) {
      if (!pending) return null;
      if (pending.timeoutDisabled) return pending;
      if (!Number.isFinite(additionalMs) || additionalMs <= 0) return pending;
      if (isExpired(pending)) {
        const expired = pending;
        const onExpire = currentOnExpire;
        clearTimer();
        pending = null;
        currentOnExpire = undefined;
        onExpire?.(expired);
        return null;
      }
      const baseRemaining = pending.paused
        ? pending.remainingMs
        : Math.max(0, pending.expiresAt - now());
      const nextRemaining = baseRemaining + additionalMs;
      const nextWindow = Math.max(pending.windowMs, nextRemaining);
      const updated: PendingUndoRecord = {
        ...pending,
        windowMs: nextWindow,
        remainingMs: nextRemaining,
        expiresAt: now() + nextRemaining,
      };
      pending = updated;
      if (!updated.paused) {
        armTimer(updated, nextRemaining);
      }
      return updated;
    },
    disableTimeout() {
      if (!pending) return null;
      if (pending.timeoutDisabled) return pending;
      if (isExpired(pending)) {
        const expired = pending;
        const onExpire = currentOnExpire;
        clearTimer();
        pending = null;
        currentOnExpire = undefined;
        onExpire?.(expired);
        return null;
      }
      clearTimer();
      const updated: PendingUndoRecord = {
        ...pending,
        expiresAt: Number.POSITIVE_INFINITY,
        remainingMs: Number.POSITIVE_INFINITY,
        paused: false,
        timeoutDisabled: true,
      };
      pending = updated;
      return updated;
    },
    undo() {
      if (!pending) return null;
      const current = pending;
      clearTimer();
      pending = null;
      currentOnExpire = undefined;
      if (isExpired(current)) {
        return null;
      }
      return current;
    },
    dismiss() {
      clearTimer();
      pending = null;
      currentOnExpire = undefined;
    },
    getPending() {
      if (pending && isExpired(pending)) {
        clearTimer();
        pending = null;
        currentOnExpire = undefined;
      }
      return pending;
    },
  };
}
