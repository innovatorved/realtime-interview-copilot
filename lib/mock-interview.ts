import {
  type ArchivedSessionSnapshot,
  buildSmartCopilotMessages,
  COMPACT_CONTEXT_TOKENS,
  type CopilotTurn,
  createSessionSnapshot,
  type SessionDebrief,
} from "@/lib/interview-memory";
import type { ChatMessage } from "@/lib/openai-stream";
import type { ResponsePreferences } from "@/lib/prompt-storage";
import {
  INTERVIEW_STAGE_OPTIONS,
  type TranscriptionSegment,
} from "@/lib/types";

export type MockRoundType = (typeof INTERVIEW_STAGE_OPTIONS)[number];
export type MockInputMode = "text" | "voice";
export type MockSessionStatus =
  | "idle"
  | "in-progress"
  | "debriefing"
  | "completed";
export type MockTurnStage =
  | "streaming-question"
  | "awaiting-answer"
  | "streaming-followup"
  | "awaiting-followup"
  | "completed";

export interface MockTurn {
  id: string;
  index: number;
  question: string;
  topicLabel: string;
  tags: string[];
  answer: string;
  followUpQuestion?: string;
  followUpAnswer?: string;
  stage: MockTurnStage;
  startedAt: number;
  completedAt?: number;
}

export const MIN_MOCK_QUESTIONS = 3;
export const MAX_MOCK_QUESTIONS = 8;
export const DEFAULT_MOCK_QUESTIONS = 5;
export const MOCK_QUESTION_COUNT_OPTIONS = [3, 4, 5, 6, 7, 8] as const;

export function resolveDefaultRoundType(stage?: string | null): MockRoundType {
  const normalized = (stage ?? "").trim().toLowerCase();
  if (normalized) {
    const match = INTERVIEW_STAGE_OPTIONS.find(
      (opt) => opt.toLowerCase() === normalized,
    );
    if (match) return match;
  }
  return "System Design";
}

export function clampMockQuestionCount(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MOCK_QUESTIONS;
  return Math.min(
    MAX_MOCK_QUESTIONS,
    Math.max(MIN_MOCK_QUESTIONS, Math.round(value)),
  );
}

const KEYWORD_TAG_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\brate\s*limit|token\s*bucket|throttl/i, "RATE LIMITING"],
  [/\bidempoten|dedup|ledger/i, "IDEMPOTENCY"],
  [/\bbackpressure|queue|kafka|pub.?sub|stream/i, "BACKPRESSURE"],
  [/\bcache|redis|memcached|ttl\b/i, "CACHING"],
  [/\bshard|partition|replicat|failover|multi.?region/i, "SCALABILITY"],
  [/\bsla|slo|latency|p99|throughput|observab/i, "RELIABILITY"],
  [/\bconflict|disagree|stakeholder|alignment/i, "STAKEHOLDERS"],
  [/\bmentor|lead|ownership|cross.?functional/i, "LEADERSHIP"],
  [/\btrade.?off|ambigu|priorit/i, "TRADE-OFFS"],
  [/\bcomplexit|big.?o|algorithm|data\s*struct|tree|graph|dp\b/i, "COMPLEXITY"],
  [/\bapi|schema|database|sql|index|transaction/i, "DATA MODEL"],
  [/\bsecurity|auth|permission|encrypt/i, "SECURITY"],
  [/\bmetric|impact|result|outcome|incident|postmortem/i, "IMPACT"],
];

const ROUND_FALLBACK_TAGS: Record<MockRoundType, string[]> = {
  "Recruiter Screen": ["BACKGROUND", "MOTIVATION", "ROLE FIT"],
  "Hiring Manager": ["OWNERSHIP", "EXECUTION", "IMPACT"],
  Technical: ["CORRECTNESS", "EDGE CASES", "COMPLEXITY"],
  "System Design": ["ARCHITECTURE", "SCALABILITY", "TRADE-OFFS"],
  Behavioral: ["STAR FORMAT", "OWNERSHIP", "OUTCOME"],
  "Final Round": ["STRATEGY", "LEADERSHIP", "BAR RAISER"],
};

export function extractMockTopicTags(
  question: string,
  roundType: MockRoundType,
): string[] {
  const matched: string[] = [];
  for (const [pattern, label] of KEYWORD_TAG_RULES) {
    if (pattern.test(question) && !matched.includes(label)) {
      matched.push(label);
      if (matched.length === 3) break;
    }
  }
  for (const fallback of ROUND_FALLBACK_TAGS[roundType]) {
    if (matched.length >= 3) break;
    if (!matched.includes(fallback)) {
      matched.push(fallback);
    }
  }
  return matched;
}

export function deriveMockTopicLabel(
  question: string,
  roundType: MockRoundType,
  index: number,
): string {
  const cleaned = question
    .replace(/^(?:question\s*\d+[:.\-\s]*)/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return `${roundType} Prompt ${index}`;
  const firstClause = cleaned.split(/[?.!]/)[0]?.trim() || cleaned;
  const trimmed = firstClause
    .replace(
      /^(?:tell me about a time when|walk me through|can you explain|how would you design|how do you handle|describe a time when|your resume highlights[^.]*\.\s*using that experience,\s*)/i,
      "",
    )
    .trim();
  const candidate = trimmed.length >= 6 ? trimmed : firstClause;
  const capitalized = candidate.charAt(0).toUpperCase() + candidate.slice(1);
  return capitalized.length > 34
    ? `${capitalized.slice(0, 33).trimEnd()}…`
    : capitalized;
}

function clipPersonaForMock(personaPrompt: string, compact: boolean): string {
  const trimmed = personaPrompt.trim();
  if (!trimmed) return "";
  const limit = compact ? 3_500 : 12_000;
  return trimmed.length > limit
    ? `${trimmed.slice(0, limit).trimEnd()}\n…[truncated]`
    : trimmed;
}

export interface BuildMockQuestionArgs {
  roundType: MockRoundType;
  questionIndex: number;
  totalQuestions: number;
  personaPrompt: string;
  company?: string;
  profileName?: string;
  previousTurns: readonly MockTurn[];
  compact?: boolean;
}

export function buildMockInterviewerQuestionMessages({
  roundType,
  questionIndex,
  totalQuestions,
  personaPrompt,
  company,
  profileName,
  previousTurns,
  compact = false,
}: BuildMockQuestionArgs): ChatMessage[] {
  const targetRole = [company?.trim(), profileName?.trim()]
    .filter(Boolean)
    .join(" — ");
  const clippedPersona = clipPersonaForMock(personaPrompt, compact);

  const systemLines = [
    `You are a seasoned interviewer conducting a realistic ${roundType} mock interview${targetRole ? ` for ${targetRole}` : ""}.`,
    `Ask Question ${questionIndex} of ${totalQuestions}.`,
    "Rules:",
    "- Output ONLY the interviewer's question in 1–3 concise, natural sentences.",
    "- Do NOT include preambles like 'Great, here is question 2' or numbering prefixes.",
    "- Anchor the question in the candidate's resume, job description, and interview notes whenever provided.",
    "- Cover a distinct angle from earlier questions in this mock round.",
  ];

  if (clippedPersona) {
    systemLines.push(`\n[CANDIDATE & ROLE CONTEXT]:\n${clippedPersona}`);
  }

  const messages: ChatMessage[] = [
    { role: "system", content: systemLines.join("\n") },
  ];

  for (const turn of previousTurns) {
    if (turn.question.trim()) {
      messages.push({ role: "assistant", content: turn.question.trim() });
    }
    if (turn.answer.trim()) {
      messages.push({ role: "user", content: turn.answer.trim() });
    }
    if (turn.followUpQuestion?.trim()) {
      messages.push({
        role: "assistant",
        content: turn.followUpQuestion.trim(),
      });
    }
    if (turn.followUpAnswer?.trim()) {
      messages.push({ role: "user", content: turn.followUpAnswer.trim() });
    }
  }

  messages.push({
    role: "user",
    content:
      previousTurns.length === 0
        ? `Begin the ${roundType} mock interview with Question 1 of ${totalQuestions}.`
        : `Proceed to Question ${questionIndex} of ${totalQuestions} on a new topic appropriate for a ${roundType} round.`,
  });

  return messages;
}

export interface BuildMockFollowUpArgs {
  roundType: MockRoundType;
  personaPrompt: string;
  company?: string;
  question: string;
  candidateAnswer: string;
  compact?: boolean;
}

export function buildMockFollowUpMessages({
  roundType,
  personaPrompt,
  company,
  question,
  candidateAnswer,
  compact = false,
}: BuildMockFollowUpArgs): ChatMessage[] {
  const clippedPersona = clipPersonaForMock(personaPrompt, compact);
  const systemLines = [
    `You are a seasoned ${roundType} interviewer${company?.trim() ? ` at ${company.trim()}` : ""}.`,
    "Ask ONE sharp, adaptive follow-up question based directly on the candidate's response.",
    "Rules:",
    "- Output ONLY the follow-up question in 1–2 concise sentences.",
    "- Probe a specific trade-off, failure mode, quantitative metric, or concrete decision from their answer.",
    "- Do NOT praise, summarize, or include labels like 'Follow-up:'.",
  ];
  if (clippedPersona) {
    systemLines.push(`\n[CANDIDATE & ROLE CONTEXT]:\n${clippedPersona}`);
  }

  return [
    { role: "system", content: systemLines.join("\n") },
    { role: "assistant", content: question.trim() },
    { role: "user", content: candidateAnswer.trim() },
    {
      role: "user",
      content:
        "Ask one concise adaptive follow-up question that drills deeper into my answer above.",
    },
  ];
}

export interface BuildMockHintPreviewArgs {
  question: string;
  personaPrompt: string;
  previousTurns: readonly MockTurn[];
  customCopilotPrompt?: string;
  responsePreferences?: Partial<ResponsePreferences> | null;
  compact?: boolean;
}

/**
 * Builds Copilot Hint Preview messages using the user's active Copilot prompt,
 * response preferences, and active profile context—completely isolated from
 * live TranscriptionContext and CopilotSessionProvider state.
 */
export function buildMockHintPreviewMessages({
  question,
  personaPrompt,
  previousTurns,
  customCopilotPrompt,
  responsePreferences,
  compact = false,
}: BuildMockHintPreviewArgs): ChatMessage[] {
  const priorCopilotTurns: CopilotTurn[] = previousTurns
    .filter((t) => t.question.trim() && t.answer.trim())
    .map((t) => ({
      id: t.id,
      question: t.question,
      answer: t.answer,
      createdAt: t.startedAt,
      kind: "copilot" as const,
    }));

  return buildSmartCopilotMessages({
    systemPrompt: customCopilotPrompt?.trim() || undefined,
    personaPrompt: personaPrompt.trim() || undefined,
    responsePreferences,
    segments: [],
    turns: priorCopilotTurns,
    explicitQuestion: question.trim(),
    maxContextTokens: compact ? COMPACT_CONTEXT_TOKENS : undefined,
    flag: "copilot",
  });
}

export function buildMockSessionTranscriptSegments(
  turns: readonly MockTurn[],
): TranscriptionSegment[] {
  const segments: TranscriptionSegment[] = [];
  let cursorSec = 0;

  const pushSeg = (
    id: string,
    text: string,
    speakerRole: "interviewer" | "candidate",
    ts: number,
  ) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const duration = Math.max(4, Math.min(90, Math.round(trimmed.length / 14)));
    segments.push({
      id,
      text: trimmed,
      words: [],
      startTime: cursorSec,
      endTime: cursorSec + duration,
      speaker: speakerRole === "interviewer" ? 0 : 1,
      audioChannel: speakerRole === "interviewer" ? "system" : "mic",
      speakerRole,
      isFinal: true,
      timestamp: new Date(ts).toISOString(),
    });
    cursorSec += duration + 2;
  };

  for (const turn of turns) {
    pushSeg(
      `${turn.id}-q`,
      `[Q${turn.index}] ${turn.question}`,
      "interviewer",
      turn.startedAt,
    );
    if (turn.answer.trim()) {
      pushSeg(
        `${turn.id}-a`,
        turn.answer,
        "candidate",
        turn.completedAt ?? turn.startedAt,
      );
    }
    if (turn.followUpQuestion?.trim()) {
      pushSeg(
        `${turn.id}-fq`,
        `[Follow-up] ${turn.followUpQuestion}`,
        "interviewer",
        turn.completedAt ?? turn.startedAt,
      );
    }
    if (turn.followUpAnswer?.trim()) {
      pushSeg(
        `${turn.id}-fa`,
        turn.followUpAnswer,
        "candidate",
        turn.completedAt ?? turn.startedAt,
      );
    }
  }

  return segments;
}

export function buildMockSessionTurns(
  turns: readonly MockTurn[],
): CopilotTurn[] {
  const result: CopilotTurn[] = [];
  for (const turn of turns) {
    if (!turn.question.trim()) continue;
    const answerParts: string[] = [];
    if (turn.answer.trim()) {
      answerParts.push(turn.answer.trim());
    }
    if (turn.followUpQuestion?.trim()) {
      answerParts.push(`**Follow-up:** ${turn.followUpQuestion.trim()}`);
      if (turn.followUpAnswer?.trim()) {
        answerParts.push(turn.followUpAnswer.trim());
      }
    }
    result.push({
      id: turn.id,
      question: turn.question.trim(),
      answer: answerParts.join("\n\n") || "(No answer recorded)",
      createdAt: turn.startedAt,
      kind: "copilot",
    });
  }
  return result;
}

export interface CreateMockArchiveSnapshotArgs {
  roundType: MockRoundType;
  questionCount: number;
  company?: string;
  profileName?: string;
  turns: readonly MockTurn[];
  debrief: SessionDebrief | null;
  debriefMarkdown: string;
  archivedAt?: number;
}

export function createMockArchiveSnapshot({
  roundType,
  questionCount,
  company,
  profileName,
  turns,
  debrief,
  debriefMarkdown,
  archivedAt = Date.now(),
}: CreateMockArchiveSnapshotArgs): ArchivedSessionSnapshot | null {
  const segments = buildMockSessionTranscriptSegments(turns);
  const copilotTurns = buildMockSessionTurns(turns);
  const completedQuestions = turns.filter(
    (t) => t.stage === "completed" || t.answer.trim().length > 0,
  ).length;
  const prefix = company?.trim() || profileName?.trim();
  const title = prefix
    ? `${prefix} · ${roundType} Mock`
    : `${roundType} Mock Interview`;

  return createSessionSnapshot({
    title,
    archivedAt,
    reason: "mock-complete",
    sessionKind: "practice",
    practiceMeta: {
      roundType,
      questionCount,
      completedQuestions,
    },
    segments,
    turns: copilotTurns,
    askMessages: [],
    completion: debriefMarkdown,
    focusedQuestion: turns[turns.length - 1]?.question,
    debrief,
  });
}

export function formatMockElapsed(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}
