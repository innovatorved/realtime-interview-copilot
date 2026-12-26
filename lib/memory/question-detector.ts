/** Diarized turn grouping, interview question detection, and focus extraction. */

import {
  filterInterviewerSegments,
  resolveSegmentSpeakerRole,
} from "@/lib/transcription/speakerRoles";
import type { SpeakerRole, TranscriptionSegment } from "@/lib/types";

const FOCUS_QUESTION_MAX_CHARS = 1200;

const QUESTION_OPENER_RE =
  /^(?:what|how|why|when|where|which|who|whom|whose|can|could|would|will|should|do|does|did|is|are|was|were|have|has|had|tell me|walk me through|talk me through|explain|describe|compare|contrast|design|implement|debug|write|give me an example|what's|how's|why's)\b/i;

const QUESTION_PHRASE_RE =
  /\b(?:difference between|walk me through|tell me about|explain how|explain why|how do you|how would you|what would you|why would you|could you|can you|have you ever|what is your|how did you|do you have any questions|questions for us|questions for me)\b/i;

export const CONSTRAINT_OR_METRIC_RE =
  /\b(?:\d+(?:[.,]\d+)?\s*(?:%|k|m|b|ms|s|sec|seconds|min|minutes|gb|tb|mb|rps|qps|tps|dau|mau|users|million|billion|thousand)|\b(?:p99|p95|sla|slo|latency|throughput|scale|scaling|budget|deadline|constraint|requirement|must|cannot|can't|migrate|architecture|database|postgres|mysql|redis|kafka|kubernetes|microservice|monolith))\b/i;

export interface DiarizedTurn {
  speaker: number | null;
  speakerRole?: SpeakerRole | null;
  text: string;
  startTime: number;
  endTime: number;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.?!])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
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

/** Fast heuristic detecting whether an utterance (single or multi-sentence)
 *  contains an interview question or actionable technical prompt. */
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

/** Return the index immediately after the last finalized segment so advancing
 *  `answerCursorIndex` never skips past an in-progress trailing interim segment. */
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

/** Keep all finalized segments plus any trailing interim segments after the
 *  last final (so live words spoken right before pressing Enter are never lost). */
export function selectReadableSegments(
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

/** Split a single Deepgram segment into contiguous per-speaker runs whenever
 *  `seg.words` contains multiple speakers (common during fast turn-taking). */
function expandSegmentSpeakerRuns(seg: TranscriptionSegment): DiarizedTurn[] {
  const role = resolveSegmentSpeakerRole(seg);
  // When deterministic channel/role metadata is present, do not split by diarizer IDs
  // across a single channel — keep the deterministic role for the whole segment.
  if (role !== null) {
    const text = seg.text.replace(/\s+/g, " ").trim();
    if (!text) return [];
    return [
      {
        speaker: typeof seg.speaker === "number" ? seg.speaker : null,
        speakerRole: role,
        text,
        startTime: seg.startTime ?? 0,
        endTime: seg.endTime ?? 0,
      },
    ];
  }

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

interface TurnBuilder {
  speaker: number | null;
  speakerRole?: DiarizedTurn["speakerRole"];
  parts: string[];
  startTime: number;
  endTime: number;
}

interface FinalizedTurnsCacheEntry {
  prefixRefs: TranscriptionSegment[];
  prefixTexts: string[];
  prefixFinals: boolean[];
  turns: DiarizedTurn[];
  bytes: number;
}

export const FINALIZED_TURNS_CACHE_MAX_ENTRIES = 8;
export const FINALIZED_TURNS_CACHE_MAX_BYTES = 2 * 1024 * 1024;

const finalizedTurnsCache: FinalizedTurnsCacheEntry[] = [];
let finalizedTurnsCacheBytes = 0;

function estimateFinalizedEntryBytes(
  prefixLen: number,
  turns: readonly DiarizedTurn[],
): number {
  let bytes = prefixLen * 32 + 128;
  for (let i = 0; i < turns.length; i++) {
    bytes += turns[i].text.length * 2 + 64;
  }
  return bytes;
}

function matchesCachedPrefix(
  segments: readonly TranscriptionSegment[],
  finalizedPrefixLen: number,
  entry: FinalizedTurnsCacheEntry,
): boolean {
  const len = entry.prefixRefs.length;
  if (len === 0 || len > finalizedPrefixLen) return false;
  if (
    segments[0] !== entry.prefixRefs[0] ||
    segments[len - 1] !== entry.prefixRefs[len - 1]
  ) {
    return false;
  }
  for (let i = 0; i < len; i++) {
    const seg = segments[i];
    if (
      seg !== entry.prefixRefs[i] ||
      seg.text !== entry.prefixTexts[i] ||
      (seg.isFinal !== false) !== entry.prefixFinals[i]
    ) {
      return false;
    }
  }
  return true;
}

function evictFinalizedTurnsCache(incomingBytes: number): void {
  while (
    finalizedTurnsCache.length > 0 &&
    (finalizedTurnsCache.length >= FINALIZED_TURNS_CACHE_MAX_ENTRIES ||
      finalizedTurnsCacheBytes + incomingBytes >
        FINALIZED_TURNS_CACHE_MAX_BYTES)
  ) {
    const oldest = finalizedTurnsCache.shift();
    if (oldest) {
      finalizedTurnsCacheBytes -= oldest.bytes;
    }
  }
}

/** Clear the finalized-prefix speaker-turn cache (primarily for tests). */
export function clearGroupedTurnsCache(): void {
  finalizedTurnsCache.length = 0;
  finalizedTurnsCacheBytes = 0;
}

/** Inspect current size and approximate byte usage of the grouped-turns cache. */
export function getGroupedTurnsCacheStats(): {
  entries: number;
  bytes: number;
  maxEntries: number;
  maxBytes: number;
} {
  return {
    entries: finalizedTurnsCache.length,
    bytes: finalizedTurnsCacheBytes,
    maxEntries: FINALIZED_TURNS_CACHE_MAX_ENTRIES,
    maxBytes: FINALIZED_TURNS_CACHE_MAX_BYTES,
  };
}

function appendSegmentRangeToTurns(
  baseTurns: readonly DiarizedTurn[],
  segments: readonly TranscriptionSegment[],
  startIdx: number,
  endIdx: number,
  finalizedOnly: boolean,
): DiarizedTurn[] {
  const prefixTurns: DiarizedTurn[] =
    baseTurns.length > 0 ? baseTurns.slice() : [];
  let activeBuilder: TurnBuilder | null = null;
  const newBuilders: TurnBuilder[] = [];

  for (let i = startIdx; i < endIdx; i++) {
    const seg = segments[i];
    if (!seg.text?.trim()) continue;
    if (finalizedOnly && seg.isFinal === false) continue;
    const runs = expandSegmentSpeakerRuns(seg);
    for (let r = 0; r < runs.length; r++) {
      const run = runs[r];
      let prevSpeaker: number | null | undefined;
      let prevRole: DiarizedTurn["speakerRole"] | undefined;
      let prevEndTime = 0;

      if (newBuilders.length > 0) {
        const last = newBuilders[newBuilders.length - 1];
        prevSpeaker = last.speaker;
        prevRole = last.speakerRole;
        prevEndTime = last.endTime;
      } else if (activeBuilder !== null) {
        prevSpeaker = activeBuilder.speaker;
        prevRole = activeBuilder.speakerRole;
        prevEndTime = activeBuilder.endTime;
      } else if (prefixTurns.length > 0) {
        const last = prefixTurns[prefixTurns.length - 1];
        prevSpeaker = last.speaker;
        prevRole = last.speakerRole;
        prevEndTime = last.endTime;
      }

      const hasRole = run.speakerRole !== undefined && run.speakerRole !== null;
      const prevHasRole = prevRole !== undefined && prevRole !== null;
      const sameSpeaker =
        prevSpeaker !== undefined &&
        (hasRole || prevHasRole
          ? prevRole === run.speakerRole
          : prevSpeaker === run.speaker);
      // For undiarized streams without role metadata, start a new line after a clear pause.
      const longPauseUndiarized =
        !hasRole &&
        run.speaker === null &&
        prevSpeaker !== undefined &&
        prevEndTime > 0 &&
        run.startTime > 0 &&
        run.startTime - prevEndTime >= 3.0;

      if (sameSpeaker && !longPauseUndiarized) {
        if (newBuilders.length > 0) {
          const last = newBuilders[newBuilders.length - 1];
          last.parts.push(run.text);
          if (run.endTime > last.endTime) last.endTime = run.endTime;
        } else {
          if (activeBuilder === null) {
            const popped = prefixTurns.pop()!;
            activeBuilder = {
              speaker: popped.speaker,
              speakerRole: popped.speakerRole,
              parts: [popped.text],
              startTime: popped.startTime,
              endTime: popped.endTime,
            };
          }
          activeBuilder.parts.push(run.text);
          if (run.endTime > activeBuilder.endTime) {
            activeBuilder.endTime = run.endTime;
          }
        }
      } else {
        newBuilders.push({
          speaker: run.speaker,
          speakerRole: run.speakerRole,
          parts: [run.text],
          startTime: run.startTime,
          endTime: run.endTime,
        });
      }
    }
  }

  if (activeBuilder !== null) {
    prefixTurns.push({
      speaker: activeBuilder.speaker,
      ...(activeBuilder.speakerRole !== undefined
        ? { speakerRole: activeBuilder.speakerRole }
        : {}),
      text:
        activeBuilder.parts.length === 1
          ? activeBuilder.parts[0]
          : activeBuilder.parts.join(" "),
      startTime: activeBuilder.startTime,
      endTime: activeBuilder.endTime,
    });
  }

  for (let i = 0; i < newBuilders.length; i++) {
    const b = newBuilders[i];
    prefixTurns.push({
      speaker: b.speaker,
      ...(b.speakerRole !== undefined ? { speakerRole: b.speakerRole } : {}),
      text: b.parts.length === 1 ? b.parts[0] : b.parts.join(" "),
      startTime: b.startTime,
      endTime: b.endTime,
    });
  }

  return prefixTurns;
}

function getOrComputeFinalizedTurns(
  segments: readonly TranscriptionSegment[],
  finalizedPrefixLen: number,
): readonly DiarizedTurn[] {
  if (finalizedPrefixLen <= 0) return [];

  let bestIdx = -1;
  let bestLen = 0;
  for (let i = finalizedTurnsCache.length - 1; i >= 0; i--) {
    const entry = finalizedTurnsCache[i];
    if (
      entry.prefixRefs.length > bestLen &&
      matchesCachedPrefix(segments, finalizedPrefixLen, entry)
    ) {
      bestIdx = i;
      bestLen = entry.prefixRefs.length;
      if (bestLen === finalizedPrefixLen) break;
    }
  }

  if (bestIdx !== -1 && bestLen === finalizedPrefixLen) {
    // Exact cache hit: refresh recency order.
    const hit = finalizedTurnsCache[bestIdx];
    if (bestIdx !== finalizedTurnsCache.length - 1) {
      finalizedTurnsCache.splice(bestIdx, 1);
      finalizedTurnsCache.push(hit);
    }
    return hit.turns;
  }

  const baseTurns = bestIdx !== -1 ? finalizedTurnsCache[bestIdx].turns : [];
  const startIdx = bestIdx !== -1 ? bestLen : 0;
  const computedTurns = appendSegmentRangeToTurns(
    baseTurns,
    segments,
    startIdx,
    finalizedPrefixLen,
    true,
  );

  const entryBytes = estimateFinalizedEntryBytes(
    finalizedPrefixLen,
    computedTurns,
  );

  if (bestIdx !== -1) {
    // Replace the extended prefix entry in place so live sessions occupy 1 slot.
    const prev = finalizedTurnsCache.splice(bestIdx, 1)[0];
    finalizedTurnsCacheBytes -= prev.bytes;
  }

  if (entryBytes <= FINALIZED_TURNS_CACHE_MAX_BYTES) {
    evictFinalizedTurnsCache(entryBytes);
    const prefixRefs = new Array<TranscriptionSegment>(finalizedPrefixLen);
    const prefixTexts = new Array<string>(finalizedPrefixLen);
    const prefixFinals = new Array<boolean>(finalizedPrefixLen);
    for (let i = 0; i < finalizedPrefixLen; i++) {
      const seg = segments[i];
      prefixRefs[i] = seg;
      prefixTexts[i] = seg.text;
      prefixFinals[i] = seg.isFinal !== false;
    }
    finalizedTurnsCache.push({
      prefixRefs,
      prefixTexts,
      prefixFinals,
      turns: computedTurns,
      bytes: entryBytes,
    });
    finalizedTurnsCacheBytes += entryBytes;
  }

  return computedTurns;
}

export function groupIntoSpeakerTurns(
  segments: readonly TranscriptionSegment[],
  includeInterim = true,
): DiarizedTurn[] {
  if (segments.length === 0) return [];

  const finalizedPrefixLen = countFinalizedPrefix(segments);
  const finalizedTurns = getOrComputeFinalizedTurns(
    segments,
    finalizedPrefixLen,
  );

  if (!includeInterim || finalizedPrefixLen >= segments.length) {
    return finalizedTurns.slice();
  }

  return appendSegmentRangeToTurns(
    finalizedTurns,
    segments,
    finalizedPrefixLen,
    segments.length,
    false,
  );
}

export function formatTurnSpeakerPrefix(turn: DiarizedTurn): string {
  if (turn.speakerRole === "interviewer") return "[Interviewer]: ";
  if (turn.speakerRole === "candidate") return "[Me]: ";
  if (turn.speaker !== null) return `[Speaker ${turn.speaker + 1}]: `;
  return "";
}

export function formatTurnsToText(turns: readonly DiarizedTurn[]): string {
  return turns.map((t) => `${formatTurnSpeakerPrefix(t)}${t.text}`).join("\n");
}

/** Format transcription segments into speaker-attributed dialogue lines
 *  (`[Speaker 1]: ...`), merging consecutive segments from the same speaker. */
export function formatDiarizedTranscript(
  segments: readonly TranscriptionSegment[],
  options?: { includeInterim?: boolean },
): string {
  const turns = groupIntoSpeakerTurns(
    segments,
    options?.includeInterim ?? true,
  );
  if (turns.length === 0) return "";
  return formatTurnsToText(turns);
}

/** Extract the focus question from pre-grouped speaker turns without rescanning segments. */
export function extractFocusQuestionFromTurns(
  speakerTurns: readonly DiarizedTurn[],
): string {
  if (speakerTurns.length === 0) return "";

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

  if (candidateText.length <= FOCUS_QUESTION_MAX_CHARS) {
    return candidateText;
  }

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

/** Extract the most recent unanswered question WITH its surrounding setup
 *  sentences (never discarding constraints/context stated right before `?`),
 *  or return `explicitQuestion` if the caller specified one directly. */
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
  if (clampedCursor === 0) {
    return extractFocusQuestionFromTurns(groupIntoSpeakerTurns(segments, true));
  }

  const afterCursor = selectReadableSegments(
    segments.slice(clampedCursor),
    true,
  );

  let working: TranscriptionSegment[];
  if (afterCursor.length > 0) {
    working = afterCursor;
  } else {
    // Scan backwards to collect only the trailing speaker's recent segments (max 16)
    // or last 10 readable segments, avoiding an O(N) full-transcript scan.
    const lastFinalIdx = countFinalizedPrefix(segments) - 1;
    const collectedReversed: TranscriptionSegment[] = [];
    let lastSpeaker: number | undefined;
    let hasNumericSpeaker = false;

    for (let i = segments.length - 1; i >= 0; i--) {
      const seg = segments[i];
      if (!seg.text?.trim()) continue;
      const isReadable = seg.isFinal !== false || i > lastFinalIdx;
      if (!isReadable) continue;

      if (collectedReversed.length === 0) {
        if (typeof seg.speaker === "number") {
          lastSpeaker = seg.speaker;
          hasNumericSpeaker = true;
        }
        collectedReversed.push(seg);
      } else if (hasNumericSpeaker) {
        if (seg.speaker !== lastSpeaker || collectedReversed.length >= 16) {
          break;
        }
        collectedReversed.push(seg);
      } else {
        if (collectedReversed.length >= 10) {
          break;
        }
        collectedReversed.push(seg);
      }
    }

    if (collectedReversed.length === 0) return "";
    working = collectedReversed.reverse();
  }

  const speakerTurns = groupIntoSpeakerTurns(working, true);
  return extractFocusQuestionFromTurns(speakerTurns);
}

/** Extract the latest unread interviewer question for hands-free Auto-Answer.
 *  Strictly ignores candidate (`mic` / `candidate`) segments after `answerCursorIndex`
 *  so candidate speech never self-triggers Auto-Answer. */
export function extractAutoAnswerQuestion(
  segments: readonly TranscriptionSegment[],
  answerCursorIndex = 0,
): string {
  if (!segments || segments.length === 0) return "";
  const clampedCursor = Math.max(
    0,
    Math.min(answerCursorIndex, segments.length),
  );
  const unreadInterviewer = filterInterviewerSegments(
    segments.slice(clampedCursor),
  );
  if (unreadInterviewer.length === 0) return "";
  const question = extractFocusQuestion(unreadInterviewer, 0);
  if (!question || !detectInterviewQuestion(question)) return "";
  return question;
}
