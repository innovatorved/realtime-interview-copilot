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

export function groupIntoSpeakerTurns(
  segments: readonly TranscriptionSegment[],
  includeInterim = true,
): DiarizedTurn[] {
  const readable = selectReadableSegments(segments, includeInterim);
  const turns: DiarizedTurn[] = [];

  for (const seg of readable) {
    const runs = expandSegmentSpeakerRuns(seg);
    for (const run of runs) {
      const prev = turns[turns.length - 1];

      const hasRole =
        run.speakerRole !== undefined && run.speakerRole !== null;
      const prevHasRole =
        prev !== undefined &&
        prev.speakerRole !== undefined &&
        prev.speakerRole !== null;

      const sameSpeaker =
        prev !== undefined &&
        (hasRole || prevHasRole
          ? prev.speakerRole === run.speakerRole
          : prev.speaker === run.speaker);
      // For undiarized streams without role metadata, start a new line after a clear pause.
      const longPauseUndiarized =
        !hasRole &&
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

export function formatTurnSpeakerPrefix(turn: DiarizedTurn): string {
  if (turn.speakerRole === "interviewer") return "[Interviewer]: ";
  if (turn.speakerRole === "candidate") return "[Me]: ";
  if (turn.speaker !== null) return `[Speaker ${turn.speaker + 1}]: `;
  return "";
}

export function formatTurnsToText(turns: readonly DiarizedTurn[]): string {
  return turns
    .map((t) => `${formatTurnSpeakerPrefix(t)}${t.text}`)
    .join("\n");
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
  const afterCursor = selectReadableSegments(
    segments.slice(clampedCursor),
    true,
  );

  let working: TranscriptionSegment[];
  if (afterCursor.length > 0) {
    working = afterCursor;
  } else {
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
