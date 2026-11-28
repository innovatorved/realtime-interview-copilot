/**
 * Full-context diarized interview memory, IndexedDB turn persistence,
 * multi-sentence question extraction, and rolling token-budgeted prompt
 * assembly for live Copilot, Summarizer, and Ask AI sessions.
 */

import { encode } from "gpt-tokenizer";
import { del, get, keys, set } from "idb-keyval";
import { DEFAULT_PROMPTS } from "@/lib/openai-stream";
import { truncateContextForBudget } from "@/lib/prompt-context";
import type { TranscriptionSegment } from "@/lib/types";

export interface CopilotTurn {
  id: string;
  question: string;
  answer: string;
  createdAt: number;
  sessionId?: string;
  kind?: "copilot" | "summarizer";
}

export interface SmartMemoryMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

const TURN_STORE_PREFIX = "ric.turns.v1.";
const MAX_PERSISTED_TURNS = 200;
/** Generous default context budget suitable for modern 32k–1M+ LLMs while
 *  keeping latency low. Fits a full 45–60 min interview verbatim. */
const DEFAULT_MAX_CONTEXT_TOKENS = 24_000;
/** Compact fallback budget automatically used if a local/small-context LLM
 *  rejects a full-context request with a context-length error. */
export const COMPACT_CONTEXT_TOKENS = 6_000;
const FOCUS_QUESTION_MAX_CHARS = 1200;

const CONTEXT_LENGTH_ERROR_RE =
  /context_length_exceeded|maximum context length|context window|too many tokens|prompt is too long|exceeds the context|input is too long|HTTP\s*413\b/i;

/** Detect provider errors caused by exceeding the model's context window. */
export function isContextLengthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return CONTEXT_LENGTH_ERROR_RE.test(msg);
}

/** Normalize and compare two interview questions to avoid duplicate auto-answers
 *  when VAD silence fires right before Deepgram finalizes the same utterance. */
export function isSameInterviewQuestion(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, "")
      .replace(/\s+/g, " ")
      .trim();
  const na = norm(a);
  const nb = norm(b);
  return na.length > 0 && na === nb;
}

function turnStorageKey(sessionId: string): string {
  return `${TURN_STORE_PREFIX}${sessionId || "default"}`;
}

function countTokens(text: string): number {
  if (!text) return 0;
  try {
    return encode(text).length;
  } catch {
    return Math.ceil(text.length / 4);
  }
}

function clipTextToTokenBudget(
  text: string,
  maxTokens: number,
  fromEnd = false,
): string {
  const trimmed = text.trim();
  if (!trimmed || maxTokens <= 0) return "";
  if (countTokens(trimmed) <= maxTokens) return trimmed;

  const avgCharsPerToken = Math.max(
    2,
    trimmed.length / Math.max(1, countTokens(trimmed)),
  );
  let charLimit = Math.max(16, Math.floor(maxTokens * avgCharsPerToken * 0.92));

  for (let i = 0; i < 4; i++) {
    const candidate = fromEnd
      ? trimmed.slice(Math.max(0, trimmed.length - charLimit)).trimStart()
      : trimmed.slice(0, charLimit).trimEnd();
    const tok = countTokens(candidate);
    if (tok <= maxTokens) {
      return fromEnd && candidate.length < trimmed.length
        ? `…${candidate}`
        : !fromEnd && candidate.length < trimmed.length
          ? `${candidate}…`
          : candidate;
    }
    charLimit = Math.max(
      12,
      Math.floor(((charLimit * maxTokens) / Math.max(1, tok)) * 0.9),
    );
  }

  const fallback = fromEnd
    ? trimmed.slice(Math.max(0, trimmed.length - charLimit))
    : trimmed.slice(0, charLimit);
  return fallback.trim();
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

export async function clearPersistedTurns(sessionId?: string): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    if (sessionId) {
      await del(turnStorageKey(sessionId));
      return;
    }
    const allKeys = await keys();
    await Promise.all(
      allKeys
        .filter(
          (k): k is string =>
            typeof k === "string" && k.startsWith(TURN_STORE_PREFIX),
        )
        .map((k) => del(k)),
    );
  } catch {
    /* non-fatal IDB failure */
  }
}

const QUESTION_OPENER_RE =
  /^(?:what|how|why|when|where|which|who|whom|whose|can|could|would|will|should|do|does|did|is|are|was|were|have|has|had|tell me|walk me through|talk me through|explain|describe|compare|contrast|design|implement|debug|write|give me an example|what's|how's|why's)\b/i;

const QUESTION_PHRASE_RE =
  /\b(?:difference between|walk me through|tell me about|explain how|explain why|how do you|how would you|what would you|why would you|could you|can you|have you ever|what is your|how did you|do you have any questions|questions for us|questions for me)\b/i;

const CONSTRAINT_OR_METRIC_RE =
  /\b(?:\d+(?:[.,]\d+)?\s*(?:%|k|m|b|ms|s|sec|seconds|min|minutes|gb|tb|mb|rps|qps|tps|dau|mau|users|million|billion|thousand)|\b(?:p99|p95|sla|slo|latency|throughput|scale|scaling|budget|deadline|constraint|requirement|must|cannot|can't|migrate|architecture|database|postgres|mysql|redis|kafka|kubernetes|microservice|monolith))\b/i;

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.?!])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Fast heuristic detecting whether an utterance (single or multi-sentence)
 * contains an interview question or actionable technical prompt.
 */
export function detectInterviewQuestion(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 8) return false;
  if (clean.includes("?")) return true;
  if (clean.split(" ").length < 3) return false;
  if (QUESTION_OPENER_RE.test(clean) || QUESTION_PHRASE_RE.test(clean)) {
    return true;
  }
  const sentences = splitSentences(clean);
  if (sentences.length > 1) {
    return sentences.some(
      (s) =>
        s.length >= 8 &&
        s.split(" ").length >= 3 &&
        (QUESTION_OPENER_RE.test(s) || QUESTION_PHRASE_RE.test(s)),
    );
  }
  return false;
}

/**
 * Return the index immediately after the last finalized segment so advancing
 * `answerCursorIndex` never skips past an in-progress trailing interim segment.
 */
export function countFinalizedPrefix(
  segments: readonly TranscriptionSegment[],
): number {
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i].isFinal !== false) {
      return i + 1;
    }
  }
  return 0;
}

/**
 * Keep all finalized segments plus any trailing interim segments after the
 * last final (so live words spoken right before pressing Enter are never lost).
 */
function selectReadableSegments(
  segments: readonly TranscriptionSegment[],
  includeInterim = true,
): TranscriptionSegment[] {
  const lastFinalIdx = countFinalizedPrefix(segments) - 1;
  const out: TranscriptionSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg.text?.trim()) continue;
    if (seg.isFinal !== false) {
      out.push(seg);
    } else if (includeInterim && i > lastFinalIdx) {
      out.push(seg);
    }
  }
  return out;
}

interface DiarizedTurn {
  speaker: number | null;
  text: string;
  startTime: number;
  endTime: number;
}

/**
 * Split a single Deepgram segment into contiguous per-speaker runs whenever
 * `seg.words` contains multiple speakers (common during fast turn-taking).
 */
function expandSegmentSpeakerRuns(seg: TranscriptionSegment): DiarizedTurn[] {
  const words = Array.isArray(seg.words) ? seg.words : [];
  if (words.length > 1) {
    let firstSpeaker: number | null = null;
    let hasMultipleSpeakers = false;
    for (const w of words) {
      if (typeof w.speaker === "number") {
        if (firstSpeaker === null) {
          firstSpeaker = w.speaker;
        } else if (w.speaker !== firstSpeaker) {
          hasMultipleSpeakers = true;
          break;
        }
      }
    }

    if (hasMultipleSpeakers) {
      const runs: DiarizedTurn[] = [];
      let currentSpeaker: number | null =
        typeof seg.speaker === "number" ? seg.speaker : firstSpeaker;
      let currentWords: string[] = [];
      let runStart = seg.startTime ?? 0;
      let runEnd = seg.startTime ?? 0;

      const flush = () => {
        const text = currentWords.join(" ").replace(/\s+/g, " ").trim();
        if (text) {
          runs.push({
            speaker: currentSpeaker,
            text,
            startTime: runStart,
            endTime: runEnd,
          });
        }
        currentWords = [];
      };

      for (const w of words) {
        const token = (w.punctuated_word ?? w.word ?? "").trim();
        if (!token) continue;
        const wordSpeaker =
          typeof w.speaker === "number" ? w.speaker : currentSpeaker;
        if (currentWords.length > 0 && wordSpeaker !== currentSpeaker) {
          flush();
          runStart = w.start ?? runEnd;
        } else if (currentWords.length === 0) {
          runStart = w.start ?? seg.startTime ?? 0;
        }
        currentSpeaker = wordSpeaker;
        currentWords.push(token);
        if (typeof w.end === "number") runEnd = w.end;
      }
      flush();

      if (runs.length > 0) return runs;
    }
  }

  const text = seg.text.replace(/\s+/g, " ").trim();
  if (!text) return [];
  return [
    {
      speaker: typeof seg.speaker === "number" ? seg.speaker : null,
      text,
      startTime: seg.startTime ?? 0,
      endTime: seg.endTime ?? 0,
    },
  ];
}

function groupIntoSpeakerTurns(
  segments: readonly TranscriptionSegment[],
  includeInterim = true,
): DiarizedTurn[] {
  const readable = selectReadableSegments(segments, includeInterim);
  const turns: DiarizedTurn[] = [];

  for (const seg of readable) {
    const runs = expandSegmentSpeakerRuns(seg);
    for (const run of runs) {
      const prev = turns[turns.length - 1];

      const sameSpeaker = prev !== undefined && prev.speaker === run.speaker;
      // For undiarized streams (OpenAI STT), start a new line after a clear pause.
      const longPauseUndiarized =
        run.speaker === null &&
        prev !== undefined &&
        prev.endTime > 0 &&
        run.startTime > 0 &&
        run.startTime - prev.endTime >= 3.0;

      if (sameSpeaker && !longPauseUndiarized) {
        prev.text = `${prev.text} ${run.text}`;
        if (run.endTime > prev.endTime) prev.endTime = run.endTime;
      } else {
        turns.push({ ...run });
      }
    }
  }

  return turns;
}

/**
 * Format transcription segments into speaker-attributed dialogue lines
 * (`[Speaker 1]: ...`), merging consecutive segments from the same speaker.
 */
export function formatDiarizedTranscript(
  segments: readonly TranscriptionSegment[],
  options?: { includeInterim?: boolean },
): string {
  const turns = groupIntoSpeakerTurns(
    segments,
    options?.includeInterim ?? true,
  );
  if (turns.length === 0) return "";
  return turns
    .map((t) =>
      t.speaker !== null ? `[Speaker ${t.speaker + 1}]: ${t.text}` : t.text,
    )
    .join("\n");
}

function formatTurnsToText(turns: readonly DiarizedTurn[]): string {
  return turns
    .map((t) =>
      t.speaker !== null ? `[Speaker ${t.speaker + 1}]: ${t.text}` : t.text,
    )
    .join("\n");
}

/**
 * Extract the most recent unanswered question WITH its surrounding setup
 * sentences (never discarding constraints/context stated right before `?`),
 * or return `explicitQuestion` if the caller specified one directly.
 */
export function extractFocusQuestion(
  segments: readonly TranscriptionSegment[],
  answerCursorIndex = 0,
  explicitQuestion?: string,
): string {
  const explicit = explicitQuestion?.trim();
  if (explicit) return explicit;
  if (!segments || segments.length === 0) return "";

  const clampedCursor = Math.max(
    0,
    Math.min(answerCursorIndex, segments.length),
  );
  const afterCursor = selectReadableSegments(
    segments.slice(clampedCursor),
    true,
  );

  let working: TranscriptionSegment[];
  if (afterCursor.length > 0) {
    working = afterCursor;
  } else {
    // Cursor is at the end (e.g. user pressed Enter again): capture the last
    // complete speaker turn (or up to 10 segments if undiarized).
    const allReadable = selectReadableSegments(segments, true);
    if (allReadable.length === 0) return "";
    const lastSpeaker = allReadable[allReadable.length - 1].speaker;
    if (typeof lastSpeaker === "number") {
      let start = allReadable.length - 1;
      while (
        start > 0 &&
        allReadable[start - 1].speaker === lastSpeaker &&
        allReadable.length - start < 16
      ) {
        start--;
      }
      working = allReadable.slice(start);
    } else {
      working = allReadable.slice(-10);
    }
  }

  // If multiple speaker/pause turns occurred after the cursor:
  // 1. Prefer the most recent turn containing an actual interview question
  //    (so candidate stalling like "Great question, let me think..." after the
  //    interviewer's question never overwrites the interviewer's question, and
  //    pause-separated OpenAI STT turns isolate the latest question cleanly).
  // 2. Otherwise fall back to the last substantive turn.
  const speakerTurns = groupIntoSpeakerTurns(working, true);
  let candidateText = "";
  if (speakerTurns.length > 1) {
    for (let i = speakerTurns.length - 1; i >= 0; i--) {
      if (detectInterviewQuestion(speakerTurns[i].text)) {
        candidateText = speakerTurns[i].text;
        break;
      }
    }
    if (!candidateText) {
      const lastTurn = speakerTurns[speakerTurns.length - 1];
      if (lastTurn.text.length >= 24) {
        candidateText = lastTurn.text;
      }
    }
  }

  if (!candidateText) {
    candidateText = speakerTurns
      .map((t) => t.text)
      .join(" ")
      .trim();
  }

  candidateText = candidateText.replace(/\s+/g, " ").trim();
  if (!candidateText) return "";

  // If the full unanswered turn fits comfortably, preserve EVERY setup sentence
  // and constraint alongside the question.
  if (candidateText.length <= FOCUS_QUESTION_MAX_CHARS) {
    return candidateText;
  }

  // For a very long unbroken monologue, locate the latest question sentence
  // and keep up to 4 preceding setup sentences + the question + any trailing
  // clarifications so constraints are preserved.
  const sentences = splitSentences(candidateText);
  for (let i = sentences.length - 1; i >= 0; i--) {
    if (detectInterviewQuestion(sentences[i])) {
      const setupStart = Math.max(0, i - 4);
      const block = sentences.slice(setupStart).join(" ").trim();
      if (block.length <= FOCUS_QUESTION_MAX_CHARS) return block;
      const tail = sentences.slice(i).join(" ").trim();
      return tail.length <= FOCUS_QUESTION_MAX_CHARS
        ? tail
        : tail.slice(-FOCUS_QUESTION_MAX_CHARS).trimStart();
    }
  }

  return candidateText.slice(-FOCUS_QUESTION_MAX_CHARS).trimStart();
}

export interface TranscriptContextWindow {
  isTruncated: boolean;
  openingContext: string;
  middleDigest: string;
  transcriptWindow: string;
}

/**
 * Build a token-budgeted diarized transcript window.
 *
 * - If the entire session fits within `budgetTokens`, returns 100% of it
 *   verbatim (`isTruncated: false`).
 * - If a marathon session exceeds `budgetTokens`, preserves:
 *   1. Opening context (head — introductions, role/team framing)
 *   2. Middle digest (questions, metrics, constraints, technical terms)
 *   3. Generous recent verbatim window (tail — ~75% of budget)
 */
export function buildTranscriptContextWindow(
  segments: readonly TranscriptionSegment[],
  budgetTokens: number,
): TranscriptContextWindow {
  const turns = groupIntoSpeakerTurns(segments, true);
  if (turns.length === 0 || budgetTokens <= 0) {
    return {
      isTruncated: false,
      openingContext: "",
      middleDigest: "",
      transcriptWindow: "",
    };
  }

  const fullText = formatTurnsToText(turns);
  if (countTokens(fullText) <= budgetTokens) {
    return {
      isTruncated: false,
      openingContext: "",
      middleDigest: "",
      transcriptWindow: fullText,
    };
  }

  const headBudget = Math.min(700, Math.floor(budgetTokens * 0.1));
  const middleBudget = Math.min(1500, Math.floor(budgetTokens * 0.15));
  const tailBudget = Math.max(
    300,
    budgetTokens - headBudget - middleBudget - 40,
  );

  // 1. Select recent verbatim turns from the end up to `tailBudget`.
  const tailLines: string[] = [];
  let tailTokens = 0;
  let tailStartIdx = turns.length;
  for (let i = turns.length - 1; i >= 0; i--) {
    const spk = turns[i].speaker;
    const line =
      spk !== null ? `[Speaker ${spk + 1}]: ${turns[i].text}` : turns[i].text;
    const cost = countTokens(line) + 1;
    if (tailTokens + cost > tailBudget && tailLines.length > 0) {
      break;
    }
    if (cost > tailBudget && tailLines.length === 0) {
      tailLines.unshift(clipTextToTokenBudget(line, tailBudget, true));
      tailStartIdx = i;
      break;
    }
    tailLines.unshift(line);
    tailTokens += cost;
    tailStartIdx = i;
  }

  // 2. Select opening turns from the beginning up to `headBudget`.
  const headLines: string[] = [];
  let headTokens = 0;
  let headEndIdx = 0;
  for (let i = 0; i < tailStartIdx; i++) {
    const spk = turns[i].speaker;
    const line =
      spk !== null ? `[Speaker ${spk + 1}]: ${turns[i].text}` : turns[i].text;
    const cost = countTokens(line) + 1;
    if (headTokens + cost > headBudget) {
      if (headLines.length === 0 && headBudget >= 80) {
        headLines.push(clipTextToTokenBudget(line, headBudget, false));
        headEndIdx = i + 1;
      }
      break;
    }
    headLines.push(line);
    headTokens += cost;
    headEndIdx = i + 1;
  }

  // 3. Extract high-signal lines (questions, constraints, metrics) from the
  //    middle portion between `headEndIdx` and `tailStartIdx`.
  let middleDigest = "";
  if (headEndIdx < tailStartIdx && middleBudget >= 60) {
    const middleTurns = turns.slice(headEndIdx, tailStartIdx);
    const salient = middleTurns
      .filter(
        (t) =>
          detectInterviewQuestion(t.text) ||
          CONSTRAINT_OR_METRIC_RE.test(t.text),
      )
      .map((t) => {
        const prefix = t.speaker !== null ? `[Speaker ${t.speaker + 1}]: ` : "";
        return `- ${prefix}${t.text}`;
      });
    if (salient.length > 0) {
      middleDigest = clipTextToTokenBudget(
        salient.join("\n"),
        middleBudget,
        true,
      );
    }
  }

  return {
    isTruncated: true,
    openingContext: headLines.join("\n"),
    middleDigest,
    transcriptWindow: tailLines.join("\n"),
  };
}

function summarizeDroppedTurns(
  droppedTurns: readonly CopilotTurn[],
  budgetTokens: number,
): string {
  if (droppedTurns.length === 0 || budgetTokens < 40) return "";
  const lines = droppedTurns.slice(-10).map((t) => {
    const q = t.question.replace(/\s+/g, " ").trim().slice(0, 160);
    const a = t.answer.replace(/\s+/g, " ").trim().slice(0, 200);
    return `- Q: ${q} -> A: ${a}`;
  });
  return clipTextToTokenBudget(lines.join("\n"), budgetTokens, true);
}

export interface BuildSmartCopilotMessagesArgs {
  systemPrompt?: string;
  personaPrompt?: string;
  segments: TranscriptionSegment[];
  turns?: CopilotTurn[];
  answerCursorIndex?: number;
  explicitQuestion?: string;
  maxContextTokens?: number;
  flag?: "copilot" | "summarizer";
}

/**
 * Full-context diarized prompt builder using `gpt-tokenizer`:
 * - Tier 1: Pinned system prompt + section-balanced interview context
 *   (Notes + Resume + JD) + compressed opening/middle digest (only when
 *   session exceeds verbatim budget)
 * - Tier 2: Recent completed Q&A turns (as real user/assistant messages)
 * - Tier 3: Full (or generous rolling) speaker-diarized live transcript +
 *   `<latest_question>` with full setup preserved
 */
export function buildSmartCopilotMessages({
  systemPrompt,
  personaPrompt,
  segments,
  turns = [],
  answerCursorIndex = 0,
  explicitQuestion,
  maxContextTokens = DEFAULT_MAX_CONTEXT_TOKENS,
  flag = "copilot",
}: BuildSmartCopilotMessagesArgs): SmartMemoryMessage[] {
  const totalBudget = Math.max(1500, maxContextTokens);
  const baseSystem =
    systemPrompt?.trim() ||
    (flag === "summarizer"
      ? DEFAULT_PROMPTS.summarizer
      : DEFAULT_PROMPTS.copilot);

  // Tier 1 static context (Notes + Resume + JD): generous & section-balanced.
  const personaBudget = Math.min(6000, Math.floor(totalBudget * 0.28));
  const clippedPersona = personaPrompt?.trim()
    ? truncateContextForBudget(personaPrompt, personaBudget)
    : "";

  const focusQuestion =
    flag === "summarizer"
      ? ""
      : extractFocusQuestion(segments, answerCursorIndex, explicitQuestion);

  // Tier 2: Pack recent completed Copilot Q&A turns (up to 22% / 5000 tokens).
  // Summarizer outputs are stored in `turns` with `kind: "summarizer"` for
  // browsing/persistence, but excluded from Tier-2 Copilot Q&A prompt history.
  const qaTurns = turns.filter((t) => t.kind !== "summarizer");
  const selectedTurns: CopilotTurn[] = [];
  let usedTier2 = 0;
  if (flag !== "summarizer" && qaTurns.length > 0) {
    const tier2Budget = Math.min(5000, Math.floor(totalBudget * 0.22));
    for (let i = qaTurns.length - 1; i >= 0; i--) {
      const turn = qaTurns[i];
      const qTokens = countTokens(turn.question);
      const aTokens = countTokens(turn.answer);
      const pairCost = qTokens + aTokens + 12;
      if (usedTier2 + pairCost > tier2Budget && selectedTurns.length > 0) {
        break;
      }
      if (pairCost > tier2Budget && selectedTurns.length === 0) {
        selectedTurns.unshift({
          ...turn,
          question: clipTextToTokenBudget(
            turn.question,
            Math.floor(tier2Budget * 0.35),
          ),
          answer: clipTextToTokenBudget(
            turn.answer,
            Math.floor(tier2Budget * 0.6),
          ),
        });
        usedTier2 = tier2Budget;
        break;
      }
      selectedTurns.unshift(turn);
      usedTier2 += pairCost;
    }
  }

  const droppedTurns =
    flag === "summarizer"
      ? []
      : qaTurns.slice(0, qaTurns.length - selectedTurns.length);

  const systemBaseTokens =
    countTokens(baseSystem) + countTokens(clippedPersona) + 40;
  const remainingAfterSystemAndTurns = Math.max(
    800,
    totalBudget - systemBaseTokens - usedTier2,
  );

  const droppedTurnsBudget =
    droppedTurns.length > 0
      ? Math.min(800, Math.floor(remainingAfterSystemAndTurns * 0.1))
      : 0;
  const droppedTurnsSummary = summarizeDroppedTurns(
    droppedTurns,
    droppedTurnsBudget,
  );

  const focusBudget =
    flag === "summarizer"
      ? 0
      : Math.min(600, Math.floor(remainingAfterSystemAndTurns * 0.15));
  const clippedFocus =
    flag === "summarizer"
      ? ""
      : clipTextToTokenBudget(focusQuestion, focusBudget, true);

  const transcriptBudget = Math.max(
    500,
    remainingAfterSystemAndTurns -
      countTokens(droppedTurnsSummary) -
      countTokens(clippedFocus) -
      140,
  );

  const transcriptCtx = buildTranscriptContextWindow(
    segments,
    transcriptBudget,
  );

  // Assemble Tier 1 system message.
  const systemParts: string[] = [baseSystem];
  if (clippedPersona) {
    systemParts.push(`[INTERVIEW CONTEXT]:\n${clippedPersona}`);
  }

  const earlierBlocks: string[] = [];
  if (transcriptCtx.openingContext) {
    earlierBlocks.push(
      `Opening of the interview:\n${transcriptCtx.openingContext}`,
    );
  }
  if (transcriptCtx.middleDigest) {
    earlierBlocks.push(
      `Key earlier questions & constraints:\n${transcriptCtx.middleDigest}`,
    );
  }
  if (droppedTurnsSummary) {
    earlierBlocks.push(`Earlier Q&A turns:\n${droppedTurnsSummary}`);
  }
  if (earlierBlocks.length > 0) {
    systemParts.push(
      `[EARLIER INTERVIEW CONTEXT]:\n${earlierBlocks.join("\n\n")}`,
    );
  }

  const messages: SmartMemoryMessage[] = [
    { role: "system", content: systemParts.join("\n\n") },
  ];

  // Assemble Tier 2 prior Q&A turns.
  for (const turn of selectedTurns) {
    if (turn.question.trim()) {
      messages.push({ role: "user", content: turn.question.trim() });
    }
    if (turn.answer.trim()) {
      messages.push({ role: "assistant", content: turn.answer.trim() });
    }
  }

  // Assemble Tier 3 final user message.
  if (flag === "summarizer") {
    const transcriptBody =
      transcriptCtx.transcriptWindow || (explicitQuestion?.trim() ?? "");
    const heading = transcriptCtx.isTruncated
      ? "[RECENT LIVE DISCUSSION TRANSCRIPT (earlier session included in system context)]:"
      : "[FULL DISCUSSION TRANSCRIPT]:";
    messages.push({
      role: "user",
      content: `${heading}\n${transcriptBody}\n\nSummarize everything discussed in the transcript above into clear, structured notes.`,
    });
    return messages;
  }

  const userParts: string[] = [];
  if (transcriptCtx.transcriptWindow) {
    const heading = transcriptCtx.isTruncated
      ? "[RECENT LIVE INTERVIEW TRANSCRIPT (earlier session included in system context)]:"
      : "[FULL LIVE INTERVIEW TRANSCRIPT]:";
    userParts.push(`${heading}\n${transcriptCtx.transcriptWindow}`);
  }

  if (clippedFocus) {
    userParts.push(`<latest_question>\n${clippedFocus}\n</latest_question>`);
  }

  userParts.push(
    "Answer the <latest_question> directly as the candidate in first person. Use ALL relevant details from the live interview transcript (including earlier setup, constraints, numbers, and follow-up references), prior Q&A turns, and the interview context (notes, resume, job description). Do not repeat earlier answers verbatim.",
  );

  messages.push({ role: "user", content: userParts.join("\n\n") });
  return messages;
}

/**
 * Build a token-budgeted snapshot of the live interview transcript and recent
 * Copilot Q&A turns for Ask AI so side-questions and coding screenshots have
 * full awareness of the ongoing interview.
 */
export function buildAskLiveContext(
  segments: readonly TranscriptionSegment[],
  turns: readonly CopilotTurn[] = [],
  maxTokens = 6000,
): string {
  if (maxTokens < 120) return "";
  const hasSegments = segments.some((s) => s.text?.trim());
  const hasTurns = turns.length > 0;
  if (!hasSegments && !hasTurns) return "";

  const parts: string[] = [];
  const turnsBudget = hasTurns
    ? Math.min(1200, Math.floor(maxTokens * 0.2))
    : 0;
  const transcriptBudget = Math.max(200, maxTokens - turnsBudget - 60);

  if (hasSegments) {
    const win = buildTranscriptContextWindow(segments, transcriptBudget);
    const blocks: string[] = [];
    if (win.openingContext) {
      blocks.push(`Opening:\n${win.openingContext}`);
    }
    if (win.middleDigest) {
      blocks.push(`Key earlier points:\n${win.middleDigest}`);
    }
    if (win.transcriptWindow) {
      blocks.push(
        win.isTruncated
          ? `Recent transcript:\n${win.transcriptWindow}`
          : win.transcriptWindow,
      );
    }
    if (blocks.length > 0) {
      parts.push(
        `[LIVE INTERVIEW TRANSCRIPT (ongoing session)]:\n${blocks.join("\n\n")}`,
      );
    }
  }

  if (hasTurns && turnsBudget >= 60) {
    const recentTurns = turns.slice(-5).map((t) => {
      const q = t.question.replace(/\s+/g, " ").trim().slice(0, 180);
      const a = t.answer.replace(/\s+/g, " ").trim().slice(0, 260);
      return `- Q: ${q}\n  A: ${a}`;
    });
    const clippedTurns = clipTextToTokenBudget(
      recentTurns.join("\n"),
      turnsBudget,
      true,
    );
    if (clippedTurns) {
      parts.push(`[RECENT COPILOT Q&A]:\n${clippedTurns}`);
    }
  }

  return parts.join("\n\n");
}
