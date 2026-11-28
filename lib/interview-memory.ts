/**
 * Lightweight 3-tier rolling conversation memory, IndexedDB turn persistence,
 * and last-question focus extraction for live interview Copilot sessions.
 */

import { del, get, keys, set } from "idb-keyval";
import { encode } from "gpt-tokenizer";
import { DEFAULT_PROMPTS } from "@/lib/openai-stream";
import { truncateContextForBudget } from "@/lib/prompt-context";
import type { TranscriptionSegment } from "@/lib/types";

export interface CopilotTurn {
  id: string;
  question: string;
  answer: string;
  createdAt: number;
  sessionId?: string;
}

export interface SmartMemoryMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

const TURN_STORE_PREFIX = "ric.turns.v1.";
const MAX_PERSISTED_TURNS = 200;
const DEFAULT_MAX_CONTEXT_TOKENS = 6000;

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

  // Approximate character slice, then refine with gpt-tokenizer.
  const avgCharsPerToken = Math.max(2, trimmed.length / Math.max(1, countTokens(trimmed)));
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
    charLimit = Math.max(12, Math.floor((charLimit * maxTokens) / Math.max(1, tok) * 0.9));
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
    await set(
      turnStorageKey(sessionId),
      turns.slice(-MAX_PERSISTED_TURNS),
    );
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
  /\b(?:difference between|walk me through|tell me about|explain how|explain why|how do you|how would you|what would you|why would you|could you|can you|have you ever|what is your|how did you)\b/i;

/**
 * Fast heuristic detecting whether an utterance looks like an interview question
 * or actionable technical prompt.
 */
export function detectInterviewQuestion(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 8) return false;
  if (clean.includes("?")) return true;
  if (clean.split(" ").length < 3) return false;
  return QUESTION_OPENER_RE.test(clean) || QUESTION_PHRASE_RE.test(clean);
}

/**
 * Extract the most recent unanswered question/utterance after `answerCursorIndex`,
 * or return `explicitQuestion` if the caller specified one directly.
 */
export function extractFocusQuestion(
  segments: TranscriptionSegment[],
  answerCursorIndex = 0,
  explicitQuestion?: string,
): string {
  const explicit = explicitQuestion?.trim();
  if (explicit) return explicit;
  if (!segments || segments.length === 0) return "";

  const clampedCursor = Math.max(0, Math.min(answerCursorIndex, segments.length));
  const afterCursor = segments.slice(clampedCursor);
  const candidateSlice =
    afterCursor.length > 0 ? afterCursor : segments.slice(-6);

  const finals = candidateSlice.filter((s) => s.isFinal !== false);
  const working = finals.length > 0 ? finals : candidateSlice;
  const joined = working
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (!joined) return "";

  const sentences = joined
    .split(/(?<=[.?!])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (let i = sentences.length - 1; i >= 0; i--) {
    if (detectInterviewQuestion(sentences[i])) {
      const tail = sentences.slice(i).join(" ").trim();
      return tail.length <= 500 ? tail : sentences[i].slice(-500);
    }
  }

  return joined.length <= 600 ? joined : joined.slice(-600).trimStart();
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

function summarizeOlderContent(
  olderTurns: CopilotTurn[],
  olderTranscript: string,
  budgetTokens: number,
): string {
  if (budgetTokens < 40) return "";
  const bullets: string[] = [];
  if (olderTranscript.trim()) {
    bullets.push(
      `Earlier transcript excerpt: ${clipTextToTokenBudget(olderTranscript, Math.floor(budgetTokens * 0.45), true)}`,
    );
  }
  if (olderTurns.length > 0) {
    const turnSummaries = olderTurns.slice(-6).map((t) => {
      const q = t.question.replace(/\s+/g, " ").trim().slice(0, 120);
      const a = t.answer.replace(/\s+/g, " ").trim().slice(0, 140);
      return `- Q: ${q} -> A: ${a}`;
    });
    bullets.push(`Earlier Q&A turns:\n${turnSummaries.join("\n")}`);
  }
  const combined = bullets.join("\n");
  return clipTextToTokenBudget(combined, budgetTokens, true);
}

/**
 * 3-tier rolling memory prompt builder using `gpt-tokenizer`:
 * - Tier 1: Pinned system prompt + persona/context + compressed rolling summary
 * - Tier 2: Recent completed Q&A turns
 * - Tier 3: Recent live transcript window + explicit `<focus_question>`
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
  const totalBudget = Math.max(1200, maxContextTokens);
  const baseSystem =
    systemPrompt?.trim() ||
    (flag === "summarizer"
      ? DEFAULT_PROMPTS.summarizer
      : DEFAULT_PROMPTS.copilot);

  // Reserve ~35% for Tier 3 live transcript + focus question + instructions.
  const tier3MinReserve = Math.min(2000, Math.floor(totalBudget * 0.35));
  const personaBudget = Math.floor(totalBudget * 0.25);
  const clippedPersona = personaPrompt?.trim()
    ? truncateContextForBudget(personaPrompt, personaBudget)
    : "";

  const clampedCursor = Math.max(0, Math.min(answerCursorIndex, segments.length));
  const recentStartIdx = Math.max(0, clampedCursor - 6);
  const olderSegments = segments.slice(0, recentStartIdx);
  const recentSegments = segments.slice(recentStartIdx);

  const olderTranscriptText = olderSegments
    .filter((s) => s.isFinal !== false)
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(" ");

  const recentTranscriptText = recentSegments
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(" ");

  const focusQuestion = extractFocusQuestion(
    segments,
    answerCursorIndex,
    explicitQuestion,
  );

  // Tier 2: Pack as many recent turns as fit within ~30% of totalBudget.
  const tier2Budget = Math.floor(totalBudget * 0.3);
  const selectedTurns: CopilotTurn[] = [];
  let usedTier2 = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    const qTokens = countTokens(turn.question);
    const aTokens = countTokens(turn.answer);
    const pairCost = qTokens + aTokens + 12;
    if (usedTier2 + pairCost > tier2Budget && selectedTurns.length > 0) {
      break;
    }
    if (pairCost > tier2Budget && selectedTurns.length === 0) {
      selectedTurns.unshift({
        ...turn,
        question: clipTextToTokenBudget(turn.question, Math.floor(tier2Budget * 0.35)),
        answer: clipTextToTokenBudget(turn.answer, Math.floor(tier2Budget * 0.6)),
      });
      usedTier2 = tier2Budget;
      break;
    }
    selectedTurns.unshift(turn);
    usedTier2 += pairCost;
  }

  const droppedTurns = turns.slice(0, turns.length - selectedTurns.length);

  // Tier 1 summary of dropped turns + older transcript.
  const systemBaseTokens = countTokens(baseSystem) + countTokens(clippedPersona);
  const summaryBudget = Math.max(
    0,
    Math.min(
      Math.floor(totalBudget * 0.15),
      totalBudget - systemBaseTokens - usedTier2 - tier3MinReserve,
    ),
  );
  const rollingSummary = summarizeOlderContent(
    droppedTurns,
    olderTranscriptText,
    summaryBudget,
  );

  const systemParts: string[] = [baseSystem];
  if (clippedPersona) {
    systemParts.push(`[interview context]:\n${clippedPersona}`);
  }
  if (rollingSummary) {
    systemParts.push(`[earlier session summary]:\n${rollingSummary}`);
  }

  const messages: SmartMemoryMessage[] = [
    { role: "system", content: systemParts.join("\n\n") },
  ];

  for (const turn of selectedTurns) {
    if (turn.question.trim()) {
      messages.push({ role: "user", content: turn.question.trim() });
    }
    if (turn.answer.trim()) {
      messages.push({ role: "assistant", content: turn.answer.trim() });
    }
  }

  const usedSoFar = messages.reduce(
    (sum, m) => sum + countTokens(m.content) + 6,
    0,
  );
  const remainingForTier3 = Math.max(400, totalBudget - usedSoFar);

  if (flag === "summarizer") {
    const transcriptForSummary = clipTextToTokenBudget(
      recentTranscriptText || focusQuestion,
      Math.max(250, remainingForTier3 - 80),
      true,
    );
    const userContent = focusQuestion
      ? `[recent live transcript]:\n${transcriptForSummary}\n\n[focus]:\n${focusQuestion}`
      : `[recent live transcript]:\n${transcriptForSummary}`;
    messages.push({ role: "user", content: userContent });
    return messages;
  }

  const clippedFocus = clipTextToTokenBudget(
    focusQuestion,
    Math.min(400, Math.floor(remainingForTier3 * 0.45)),
    true,
  );
  const transcriptBudget = Math.max(
    150,
    remainingForTier3 - countTokens(clippedFocus) - 80,
  );
  const clippedRecent = clipTextToTokenBudget(
    recentTranscriptText,
    transcriptBudget,
    true,
  );

  const userParts: string[] = [];
  if (clippedRecent && clippedRecent !== clippedFocus) {
    userParts.push(`[recent live transcript]:\n${clippedRecent}`);
  }
  userParts.push(`<focus_question>\n${clippedFocus}\n</focus_question>`);
  userParts.push(
    "Answer ONLY the <focus_question> above directly as the candidate. Do not repeat earlier answers.",
  );

  messages.push({ role: "user", content: userParts.join("\n\n") });
  return messages;
}
