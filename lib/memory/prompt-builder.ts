/** Token-budgeted rolling prompt assembly for Copilot, Summarizer, and Ask AI. */

import { DEFAULT_PROMPTS } from "@/lib/openai-stream";
import { truncateContextForBudget } from "@/lib/prompt-context";
import {
  formatResponseStyleDirectives,
  type ResponsePreferences,
} from "@/lib/prompt-storage";
import { countTokens } from "@/lib/token-cache";
import type { TranscriptionSegment } from "@/lib/types";
import {
  CONSTRAINT_OR_METRIC_RE,
  type DiarizedTurn,
  detectInterviewQuestion,
  extractFocusQuestion,
  extractFocusQuestionFromTurns,
  formatTurnSpeakerPrefix,
  formatTurnsToText,
  groupIntoSpeakerTurns,
} from "./question-detector";
import type { ArchivedAskMessage, CopilotTurn } from "./turn-store";

export interface SmartMemoryMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Generous default context budget suitable for modern 32k–1M+ LLMs while
 *  keeping latency low. Fits a full 45–60 min interview verbatim. */
const DEFAULT_MAX_CONTEXT_TOKENS = 24_000;

/** Compact fallback budget automatically used if a local/small-context LLM
 *  rejects a full-context request with a context-length error. */
export const COMPACT_CONTEXT_TOKENS = 6_000;

const CONTEXT_LENGTH_ERROR_RE =
  /context_length_exceeded|maximum context length|context window|too many tokens|prompt is too long|exceeds the context|input is too long|HTTP\s*413\b/i;

/** Detect provider errors caused by exceeding the model's context window. */
export function isContextLengthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return CONTEXT_LENGTH_ERROR_RE.test(msg);
}

function clipTextToTokenBudget(
  text: string,
  maxTokens: number,
  fromEnd = false,
): string {
  const trimmed = text.trim();
  if (!trimmed || maxTokens <= 0) return "";
  const totalTokens = countTokens(trimmed);
  if (totalTokens <= maxTokens) return trimmed;

  const contentBudget = maxTokens > 2 ? maxTokens - 1 : maxTokens;
  const avgCharsPerToken = Math.max(
    1,
    trimmed.length / Math.max(1, totalTokens),
  );
  let charLimit = Math.max(
    1,
    Math.floor(contentBudget * avgCharsPerToken * 0.92),
  );

  for (let i = 0; i < 6; i++) {
    const candidate = fromEnd
      ? trimmed.slice(Math.max(0, trimmed.length - charLimit)).trimStart()
      : trimmed.slice(0, charLimit).trimEnd();
    const withEllipsis =
      maxTokens > 2 && candidate.length < trimmed.length
        ? fromEnd
          ? `…${candidate}`
          : `${candidate}…`
        : candidate;
    const tok = countTokens(withEllipsis);
    if (tok <= maxTokens) {
      return withEllipsis;
    }
    if (charLimit <= 1) return "";
    charLimit = Math.max(
      1,
      Math.min(
        charLimit - 1,
        Math.floor(((charLimit * contentBudget) / Math.max(1, tok)) * 0.9),
      ),
    );
  }

  const fallback = (
    fromEnd
      ? trimmed.slice(Math.max(0, trimmed.length - charLimit))
      : trimmed.slice(0, charLimit)
  ).trim();
  return countTokens(fallback) <= maxTokens ? fallback : "";
}

export interface TranscriptContextWindow {
  isTruncated: boolean;
  openingContext: string;
  middleDigest: string;
  transcriptWindow: string;
}

interface CachedTurnMetrics {
  speaker: number | null;
  text: string;
  line: string;
  tokens?: number;
  isSalient?: boolean;
  salientLine?: string;
  salientTokens?: number;
}

const turnMetricsCache = new WeakMap<DiarizedTurn, CachedTurnMetrics>();

function getOrCreateTurnMetrics(turn: DiarizedTurn): CachedTurnMetrics {
  const existing = turnMetricsCache.get(turn);
  if (
    existing !== undefined &&
    existing.speaker === turn.speaker &&
    existing.text === turn.text
  ) {
    return existing;
  }
  const line =
    turn.speaker !== null
      ? `[Speaker ${turn.speaker + 1}]: ${turn.text}`
      : turn.text;
  const metrics: CachedTurnMetrics = {
    speaker: turn.speaker,
    text: turn.text,
    line,
  };
  turnMetricsCache.set(turn, metrics);
  return metrics;
}

function getTurnTokenCount(turn: DiarizedTurn): {
  line: string;
  tokens: number;
} {
  const metrics = getOrCreateTurnMetrics(turn);
  if (metrics.tokens === undefined) {
    metrics.tokens = countTokens(metrics.line);
  }
  return { line: metrics.line, tokens: metrics.tokens };
}

function getTurnSalience(turn: DiarizedTurn): CachedTurnMetrics | null {
  const metrics = getOrCreateTurnMetrics(turn);
  if (metrics.isSalient === undefined) {
    metrics.isSalient =
      detectInterviewQuestion(turn.text) ||
      CONSTRAINT_OR_METRIC_RE.test(turn.text);
  }
  return metrics.isSalient ? metrics : null;
}

function buildTranscriptContextWindowFromTurns(
  turns: readonly DiarizedTurn[],
  budgetTokens: number,
): TranscriptContextWindow {
  if (turns.length === 0 || budgetTokens <= 0) {
    return {
      isTruncated: false,
      openingContext: "",
      middleDigest: "",
      transcriptWindow: "",
    };
  }

  // Sum cached per-turn token counts (+1 newline overhead between turns) instead
  // of synchronously encoding the full joined transcript, stopping early as soon
  // as the budget is exceeded so non-salient middle turns are never tokenized.
  let totalTokens = 0;
  let overBudget = false;

  for (let i = 0; i < turns.length; i++) {
    const { tokens } = getTurnTokenCount(turns[i]);
    totalTokens += tokens + (i > 0 ? 1 : 0);
    if (totalTokens > budgetTokens) {
      overBudget = true;
      break;
    }
  }

  if (!overBudget) {
    const formattedLines = new Array<string>(turns.length);
    for (let i = 0; i < turns.length; i++) {
      formattedLines[i] = getOrCreateTurnMetrics(turns[i]).line;
    }
    return {
      isTruncated: false,
      openingContext: "",
      middleDigest: "",
      transcriptWindow: formattedLines.join("\n"),
    };
  }

  const headBudget =
    budgetTokens >= 400 ? Math.min(700, Math.floor(budgetTokens * 0.1)) : 0;
  const middleBudget =
    budgetTokens >= 400 ? Math.min(1500, Math.floor(budgetTokens * 0.15)) : 0;
  const overhead = budgetTokens >= 400 ? 40 : 0;
  const tailBudget = Math.max(
    1,
    budgetTokens - headBudget - middleBudget - overhead,
  );

  // 1. Select recent verbatim turns from the end up to `tailBudget`.
  const tailLinesReversed: string[] = [];
  let tailTokens = 0;
  let tailStartIdx = turns.length;
  for (let i = turns.length - 1; i >= 0; i--) {
    const { line, tokens } = getTurnTokenCount(turns[i]);
    const cost = tokens + 1;
    if (tailTokens + cost > tailBudget && tailLinesReversed.length > 0) {
      break;
    }
    if (cost > tailBudget && tailLinesReversed.length === 0) {
      tailLinesReversed.push(clipTextToTokenBudget(line, tailBudget, true));
      tailStartIdx = i;
      break;
    }
    tailLinesReversed.push(line);
    tailTokens += cost;
    tailStartIdx = i;
  }
  const tailLines = tailLinesReversed.reverse();

  // 2. Select opening turns from the beginning up to `headBudget`.
  const headLines: string[] = [];
  let headTokens = 0;
  let headEndIdx = 0;
  for (let i = 0; i < tailStartIdx; i++) {
    const { line, tokens } = getTurnTokenCount(turns[i]);
    const cost = tokens + 1;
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

  // 3. Extract high-signal lines (questions, constraints, metrics) from the middle.
  let middleDigest = "";
  if (headEndIdx < tailStartIdx && middleBudget >= 60) {
    const salientLines: string[] = [];
    const salientTokens: number[] = [];
    let salientTotalTokens = 0;

    for (let i = headEndIdx; i < tailStartIdx; i++) {
      const metrics = getTurnSalience(turns[i]);
      if (metrics !== null) {
        if (metrics.salientLine === undefined) {
          metrics.salientLine = `- ${metrics.line}`;
          metrics.salientTokens = countTokens(metrics.salientLine);
        }
        const tok = metrics.salientTokens ?? countTokens(metrics.salientLine);
        salientTotalTokens += tok + (salientLines.length > 0 ? 1 : 0);
        salientLines.push(metrics.salientLine);
        salientTokens.push(tok);
      }
    }

    if (salientLines.length > 0) {
      if (salientTotalTokens <= middleBudget) {
        middleDigest = salientLines.join("\n");
      } else {
        const keptReversed: string[] = [];
        let used = 0;
        for (let i = salientLines.length - 1; i >= 0; i--) {
          const cost = salientTokens[i] + (keptReversed.length > 0 ? 1 : 0);
          if (used + cost > middleBudget && keptReversed.length > 0) {
            break;
          }
          if (cost > middleBudget && keptReversed.length === 0) {
            keptReversed.push(
              clipTextToTokenBudget(salientLines[i], middleBudget, true),
      );
            break;
          }
          keptReversed.push(salientLines[i]);
          used += cost;
        }
        middleDigest = keptReversed.reverse().join("\n");
      }
    }
  }

  return {
    isTruncated: true,
    openingContext: headLines.join("\n"),
    middleDigest,
    transcriptWindow: tailLines.join("\n"),
  };
}

/** Build a token-budgeted diarized transcript window. */
export function buildTranscriptContextWindow(
  segments: readonly TranscriptionSegment[],
  budgetTokens: number,
): TranscriptContextWindow {
  return buildTranscriptContextWindowFromTurns(
    groupIntoSpeakerTurns(segments, true),
    budgetTokens,
  );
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
  responsePreferences?: Partial<ResponsePreferences> | null;
}

/** Full-context diarized prompt builder using `gpt-tokenizer`. */
export function buildSmartCopilotMessages({
  systemPrompt,
  personaPrompt,
  segments,
  turns = [],
  answerCursorIndex = 0,
  explicitQuestion,
  maxContextTokens = DEFAULT_MAX_CONTEXT_TOKENS,
  flag = "copilot",
  responsePreferences,
}: BuildSmartCopilotMessagesArgs): SmartMemoryMessage[] {
  const totalBudget = Math.max(1500, maxContextTokens);
  const rawSystem =
    systemPrompt?.trim() ||
    (flag === "summarizer"
      ? DEFAULT_PROMPTS.summarizer
      : DEFAULT_PROMPTS.copilot);
  const styleDirectives = formatResponseStyleDirectives(
    responsePreferences,
    flag,
  );
  const baseSystem = styleDirectives
    ? `${rawSystem}\n\n${styleDirectives}`
    : rawSystem;

  const personaBudget = Math.min(6000, Math.floor(totalBudget * 0.28));
  const clippedPersona = personaPrompt?.trim()
    ? truncateContextForBudget(personaPrompt, personaBudget)
    : "";

  const groupedTurns = groupIntoSpeakerTurns(segments, true);

  const focusQuestion =
    flag === "summarizer"
      ? ""
      : explicitQuestion?.trim()
        ? explicitQuestion.trim()
        : answerCursorIndex <= 0
          ? extractFocusQuestionFromTurns(groupedTurns)
      : extractFocusQuestion(segments, answerCursorIndex, explicitQuestion);

  const qaTurns = turns.filter((t) => t.kind !== "summarizer");
  const selectedTurnsReversed: CopilotTurn[] = [];
  let usedTier2 = 0;
  if (flag !== "summarizer" && qaTurns.length > 0) {
    const tier2Budget = Math.min(5000, Math.floor(totalBudget * 0.22));
    for (let i = qaTurns.length - 1; i >= 0; i--) {
      const turn = qaTurns[i];
      const qTokens = countTokens(turn.question);
      const aTokens = countTokens(turn.answer);
      const pairCost = qTokens + aTokens + 12;
      if (
        usedTier2 + pairCost > tier2Budget &&
        selectedTurnsReversed.length > 0
      ) {
        break;
      }
      if (pairCost > tier2Budget && selectedTurnsReversed.length === 0) {
        selectedTurnsReversed.push({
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
      selectedTurnsReversed.push(turn);
      usedTier2 += pairCost;
    }
  }
  const selectedTurns = selectedTurnsReversed.reverse();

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

  const transcriptCtx = buildTranscriptContextWindowFromTurns(
    groupedTurns,
    transcriptBudget,
  );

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

  for (const turn of selectedTurns) {
    const q = turn.question.trim();
    const a = turn.answer.trim();
    if (q && a) {
      messages.push({ role: "user", content: q });
      messages.push({ role: "assistant", content: a });
    }
  }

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

/** Build a token-budgeted snapshot of the live interview transcript and recent
 *  Copilot Q&A turns for Ask AI. */
export function buildAskLiveContext(
  segments: readonly TranscriptionSegment[],
  turns: readonly CopilotTurn[] = [],
  maxTokens = 6000,
): string {
  if (maxTokens < 120) return "";
  const qaTurns = turns.filter((t) => t.kind !== "summarizer");
  const hasSegments = segments.some((s) => s.text?.trim());
  const hasTurns = qaTurns.length > 0;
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
    const recentTurns = qaTurns.slice(-5).map((t) => {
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

export const DEBRIEF_SYSTEM_PROMPT = `You are an expert technical interview coach producing a structured post-interview debrief from a recorded interview transcript, Copilot Q&A turns, and Ask AI side-questions.

Respond in clean Markdown with EXACTLY these four level-2 headings in order:
## Key Moments
- 2–4 concise, concrete bullets capturing the main technical/behavioral moments, trade-offs, and decisions discussed.

## Strengths
- 2–4 specific strengths demonstrated (clarity, quantitative reasoning, proactive edge-case handling, etc.).

## Gaps
- 2–4 concrete areas where answers could be sharper, deeper, or better structured.

## Follow-Up Items
- [ ] 2–4 actionable next steps or study items before the next interview round.

Ground every point in the provided session content. Keep bullets crisp and high-signal.`;

export interface BuildDebriefPromptMessagesArgs {
  personaPrompt?: string;
  segments: TranscriptionSegment[];
  turns?: CopilotTurn[];
  askMessages?: ArchivedAskMessage[];
  completion?: string;
  maxContextTokens?: number;
}

/** Build structured post-session debrief messages via the existing summarizer prompt pipeline. */
export function buildDebriefPromptMessages({
  personaPrompt,
  segments,
  turns = [],
  askMessages = [],
  completion = "",
  maxContextTokens,
}: BuildDebriefPromptMessagesArgs): SmartMemoryMessage[] {
  const extraParts: string[] = [];
  const qaTurns = turns.filter((t) => t.kind !== "summarizer");
  if (qaTurns.length > 0) {
    extraParts.push(
      `[COPILOT Q&A TURNS]:\n${qaTurns
        .slice(-12)
        .map((t) => `Q: ${t.question.trim()}\nA: ${t.answer.trim()}`)
        .join("\n\n")}`,
    );
  }
  const askWithText = askMessages.filter((m) => m.text.trim().length > 0);
  if (askWithText.length > 0) {
    extraParts.push(
      `[ASK AI THREAD]:\n${askWithText
        .slice(-12)
        .map(
          (m) =>
            `${m.role === "user" ? "User" : "Assistant"}: ${m.text.trim()}`,
        )
        .join("\n")}`,
    );
  }
  if (segments.length === 0 && extraParts.length === 0 && completion.trim()) {
    extraParts.push(`[SESSION OUTPUT]:\n${completion.trim()}`);
  }

  const baseMessages = buildSmartCopilotMessages({
    systemPrompt: DEBRIEF_SYSTEM_PROMPT,
    personaPrompt,
    segments,
    turns: [],
    explicitQuestion: extraParts.join("\n\n") || undefined,
    maxContextTokens,
    flag: "summarizer",
  });

  const lastIdx = baseMessages.length - 1;
  if (lastIdx >= 0 && baseMessages[lastIdx].role === "user") {
    const appendix =
      segments.length > 0 && extraParts.length > 0
        ? `\n\n${extraParts.join("\n\n")}`
        : "";
    baseMessages[lastIdx] = {
      role: "user",
      content: `${baseMessages[lastIdx].content.replace(
        /\n\nSummarize everything discussed in the transcript above into clear, structured notes\.$/,
        "",
      )}${appendix}\n\nGenerate the structured interview debrief with ## Key Moments, ## Strengths, ## Gaps, and ## Follow-Up Items.`,
    };
  }

  return baseMessages;
}
