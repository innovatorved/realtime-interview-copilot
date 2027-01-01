import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encode } from "gpt-tokenizer";
import { buildMaskedByokStatus, mergeByokPartial } from "./byok-shared";
import {
  ARCHIVE_INDEX_KEY,
  archivedSessionItemKey,
  buildAskLiveContext,
  buildDebriefPromptMessages,
  buildSessionMeta,
  buildSmartCopilotMessages,
  buildTranscriptContextWindow,
  COMPACT_CONTEXT_TOKENS,
  countFinalizedPrefix,
  createSessionSnapshot,
  createUndoRollbackManager,
  deleteArchivedSession,
  deserializeSessionSnapshot,
  detectInterviewQuestion,
  extractAutoAnswerQuestion,
  extractFocusQuestion,
  formatDiarizedTranscript,
  hasSessionSnapshotData,
  isContextLengthError,
  isSameInterviewQuestion,
  LEGACY_ARCHIVED_SESSIONS_KEY,
  loadArchivedSession,
  loadArchivedSessionIndex,
  loadArchivedSessions,
  parseDebriefMarkdown,
  saveArchivedSession,
  serializeSessionSnapshot,
  SESSION_UNDO_EXTEND_MS,
  SESSION_UNDO_WINDOW_MS,
  updateArchivedSession,
  type ArchivedAskMessage,
  type ArchivedSessionSnapshot,
  type CopilotTurn,
  type SessionStorageAdapter,
} from "./interview-memory";
import {
  clearGroupedTurnsCache,
  FINALIZED_TURNS_CACHE_MAX_ENTRIES,
  getGroupedTurnsCacheStats,
  groupIntoSpeakerTurns,
} from "./memory/question-detector";
import {
  buildAskThreadOpenAiMessages,
  DEFAULT_ASK_SYSTEM_PROMPT,
  DEFAULT_COPILOT_PROMPT,
  DEFAULT_PROMPTS,
  DEFAULT_SUMMARIZER_PROMPT,
} from "./openai-stream";
import {
  buildContextBlock,
  clearTruncateContextCache,
  getTruncateContextCacheStats,
  TRUNCATE_CONTEXT_CACHE_MAX_BYTES,
  TRUNCATE_CONTEXT_CACHE_MAX_ENTRIES,
  truncateContextForBudget,
} from "./prompt-context";
import {
  DEFAULT_RESPONSE_PREFERENCES,
  formatResponseStyleDirectives,
  normalizeResponsePreferences,
} from "./prompt-storage";
import {
  BoundedLruCache,
  clearTokenCountCache,
  countTokens,
  getTokenCountCacheStats,
  setTokenEncoderForTesting,
  TOKEN_COUNT_CACHE_MAX_BYTES,
  TOKEN_COUNT_CACHE_MAX_ENTRIES,
} from "./token-cache";
import { buildByokQueryString } from "./transcription/deepgramLiveConnection";
import {
  filterInterviewerSegments,
  getSegmentSpeakerLabel,
  isCandidateSegment,
  isInterviewerSegment,
  resolveSegmentSpeakerRole,
} from "./transcription/speakerRoles";
import { formatTranscriptMarkdown } from "./transcription/transcript-persistence";
import type { TranscriptionSegment } from "./types";

function seg(
  id: string,
  text: string,
  opts: Partial<TranscriptionSegment> = {},
): TranscriptionSegment {
  return {
    id,
    text,
    words: [],
    startTime: opts.startTime ?? 0,
    endTime: opts.endTime ?? 1,
    isFinal: opts.isFinal ?? true,
    speaker: opts.speaker,
    ...(opts.audioChannel !== undefined
      ? { audioChannel: opts.audioChannel }
      : {}),
    ...(opts.speakerRole !== undefined
      ? { speakerRole: opts.speakerRole }
      : {}),
    timestamp: opts.timestamp ?? "2026-01-01T00:00:00.000Z",
  };
}

describe("prompt-context section-aware budgeting", () => {
  it("preserves full notes, resume, and JD when under budget", () => {
    const bg = buildContextBlock({
      existingBg: "Focus on distributed systems leadership.",
      resumeText: "Senior Engineer at Acme Corp. Built Kafka pipelines.",
      jobDescription: "Staff Backend Engineer working on Go and Postgres.",
    });
    const out = truncateContextForBudget(bg, 2000);
    assert.equal(out, bg);
  });

  it("never drops Job Description or Interview Notes when Resume is huge", () => {
    const hugeResume = Array.from(
      { length: 400 },
      (_, i) =>
        `Project ${i}: Built scalable distributed microservice with Go.`,
    ).join(" ");
    const bg = buildContextBlock({
      existingBg:
        "Key talking point: emphasize p99 latency drop from 400ms to 35ms.",
      resumeText: hugeResume,
      jobDescription:
        "Role requires strong Kubernetes, Postgres, and multi-region failover.",
    });

    const out = truncateContextForBudget(bg, 500);
    assert.ok(out.includes("p99 latency drop from 400ms to 35ms"));
    assert.ok(out.includes("--- RESUME ---"));
    assert.ok(out.includes("--- JOB DESCRIPTION ---"));
    assert.ok(out.includes("multi-region failover"));
  });

  it("handles empty or zero-budget inputs cleanly", () => {
    assert.equal(truncateContextForBudget("", 500), "");
    assert.equal(truncateContextForBudget("hello", 0), "");
  });
});

describe("diarization & cursor helpers", () => {
  it("merges consecutive segments from the same speaker and keeps speaker labels", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "We run 50k RPS during Black Friday.", { speaker: 0 }),
      seg("2", "Currently Postgres has deadlocks.", { speaker: 0 }),
      seg("3", "I would decouple writes with an outbox.", { speaker: 1 }),
      seg("4", "How would you handle idempotency?", { speaker: 0 }),
    ];

    const formatted = formatDiarizedTranscript(segments);
    assert.equal(
      formatted,
      [
        "[Speaker 1]: We run 50k RPS during Black Friday. Currently Postgres has deadlocks.",
        "[Speaker 2]: I would decouple writes with an outbox.",
        "[Speaker 1]: How would you handle idempotency?",
      ].join("\n"),
    );
  });

  it("countFinalizedPrefix stops before trailing interim segments", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "First final.", { isFinal: true }),
      seg("2", "Second final.", { isFinal: true }),
      seg("3", "Interviewer still speaking...", { isFinal: false }),
    ];
    assert.equal(countFinalizedPrefix(segments), 2);
  });
});

describe("detectInterviewQuestion & extractFocusQuestion", () => {
  it("detects multi-sentence questions even without a question mark", () => {
    assert.equal(
      detectInterviewQuestion(
        "So we have a distributed cache across three regions. Walk me through how you would invalidate it",
      ),
      true,
    );
    assert.equal(detectInterviewQuestion("Okay sounds good."), false);
    assert.equal(detectInterviewQuestion("Yeah."), false);
  });

  it("preserves full multi-sentence setup and constraints before the question", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "We have an e-commerce checkout service at 50k RPS.", {
        speaker: 0,
      }),
      seg("2", "Postgres pessimistic locking causes 5-second tail latency.", {
        speaker: 0,
      }),
      seg("3", "We cannot change the payment gateway.", { speaker: 0 }),
      seg("4", "How would you redesign this?", { speaker: 0 }),
    ];

    const focus = extractFocusQuestion(segments, 0);
    assert.ok(focus.includes("50k RPS"));
    assert.ok(focus.includes("5-second tail latency"));
    assert.ok(focus.includes("cannot change the payment gateway"));
    assert.ok(focus.includes("How would you redesign this?"));
  });

  it("isolates the interviewer's full question turn after candidate finishes speaking", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "In my last job I migrated our billing service to Go.", {
        speaker: 1,
      }),
      seg("2", "Got it, thanks for that context.", { speaker: 0 }),
      seg("3", "Suppose traffic spikes 10x overnight. What breaks first?", {
        speaker: 0,
      }),
    ];

    const focus = extractFocusQuestion(segments, 0);
    assert.ok(focus.includes("traffic spikes 10x overnight"));
    assert.ok(focus.includes("What breaks first?"));
    assert.ok(!focus.includes("migrated our billing service"));
  });

  it("falls back to last complete speaker turn when cursor is at the end", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "Earlier greeting.", { speaker: 1 }),
      seg("2", "Assume 10 million daily active users.", { speaker: 0 }),
      seg("3", "How would you design the notification fanout?", { speaker: 0 }),
    ];

    const focus = extractFocusQuestion(segments, segments.length);
    assert.ok(focus.includes("10 million daily active users"));
    assert.ok(focus.includes("notification fanout"));
  });
});

describe("buildSmartCopilotMessages full context", () => {
  it("sends the ENTIRE diarized transcript (not just last 6 segments) plus notes/resume/JD", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "Welcome! Our platform team uses Kafka, Go, and Postgres.", {
        speaker: 0,
      }),
      ...Array.from({ length: 18 }, (_, i) =>
        seg(
          `${i + 2}`,
          `Discussion point ${i + 1} about service reliability.`,
          {
            speaker: i % 2,
          },
        ),
      ),
      seg(
        "20",
        "Based on what we shared earlier, do you have any questions for us?",
        { speaker: 0 },
      ),
    ];

    const turns: CopilotTurn[] = [
      {
        id: "t1",
        question: "Tell me about a tough outage you debugged.",
        answer: "I resolved a Postgres connection pool exhaustion incident.",
        createdAt: 1,
      },
    ];

    const persona = buildContextBlock({
      existingBg: "Target role: Staff Infra Engineer.",
      resumeText: "Led Kafka migration at FinTech Inc.",
      jobDescription: "Build high-throughput Go services.",
    });

    const messages = buildSmartCopilotMessages({
      personaPrompt: persona,
      segments,
      turns,
      answerCursorIndex: 19,
      flag: "copilot",
    });

    const systemMsg = messages[0];
    assert.equal(systemMsg.role, "system");
    assert.ok(systemMsg.content.includes("Staff Infra Engineer"));
    assert.ok(systemMsg.content.includes("Led Kafka migration"));
    assert.ok(systemMsg.content.includes("Build high-throughput Go services"));

    // Prior Q&A turn is present as real history messages
    assert.equal(messages[1].role, "user");
    assert.ok(messages[1].content.includes("tough outage"));
    assert.equal(messages[2].role, "assistant");

    // Final user message contains the FULL diarized transcript including segment 1!
    const finalUser = messages[messages.length - 1];
    assert.equal(finalUser.role, "user");
    assert.ok(finalUser.content.includes("[FULL LIVE INTERVIEW TRANSCRIPT]"));
    assert.ok(
      finalUser.content.includes(
        "[Speaker 1]: Welcome! Our platform team uses Kafka, Go, and Postgres.",
      ),
    );
    assert.ok(finalUser.content.includes("<latest_question>"));
    assert.ok(finalUser.content.includes("do you have any questions for us?"));
  });

  it("summarizer mode receives the full session transcript regardless of answerCursorIndex", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "Opening: We are hiring for the Payments Core team.", {
        speaker: 0,
      }),
      ...Array.from({ length: 15 }, (_, i) =>
        seg(`${i + 2}`, `Detail ${i + 1} about ledger consistency.`, {
          speaker: i % 2,
        }),
      ),
      seg("17", "Next step is a panel interview on Friday.", { speaker: 0 }),
    ];

    const messages = buildSmartCopilotMessages({
      segments,
      answerCursorIndex: 16,
      flag: "summarizer",
    });

    const userMsg = messages[messages.length - 1];
    assert.ok(userMsg.content.includes("Payments Core team"));
    assert.ok(userMsg.content.includes("panel interview on Friday"));
    assert.ok(userMsg.content.includes("Summarize everything discussed"));
  });

  it("excludes stored summarizer turns from Tier-2 Copilot Q&A history", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "How does Postgres MVCC avoid read locks?", { speaker: 0 }),
    ];
    const turns: CopilotTurn[] = [
      {
        id: "t1",
        question: "Tell me about your Kafka work.",
        answer: "I built an idempotent consumer pipeline.",
        createdAt: 1,
        kind: "copilot",
      },
      {
        id: "s1",
        question: "Discussion Summary",
        answer: "## Overview\nWe discussed Kafka and Postgres.",
        createdAt: 2,
        kind: "summarizer",
      },
    ];

    const messages = buildSmartCopilotMessages({
      segments,
      turns,
      flag: "copilot",
    });

    const serialized = messages.map((m) => m.content).join("\n");
    assert.ok(serialized.includes("idempotent consumer pipeline"));
    assert.ok(!serialized.includes("## Overview"));
  });

  it("preserves head + salient middle + recent tail when transcript exceeds budget", () => {
    const segments: TranscriptionSegment[] = [
      seg("0", "Intro: We are building a global payments ledger in Rust.", {
        speaker: 0,
      }),
      ...Array.from({ length: 80 }, (_, i) =>
        seg(
          `m-${i}`,
          i === 25
            ? "Important constraint: p99 latency must stay under 20ms at 100k RPS."
            : `Long filler discussion segment number ${i} with general commentary about process and workflow.`,
          { speaker: i % 2 },
        ),
      ),
      seg("last", "Final question: how do you test failover?", { speaker: 0 }),
    ];

    const win = buildTranscriptContextWindow(segments, 600);
    assert.equal(win.isTruncated, true);
    assert.ok(win.openingContext.includes("global payments ledger in Rust"));
    assert.ok(win.middleDigest.includes("p99 latency must stay under 20ms"));
    assert.ok(win.transcriptWindow.includes("how do you test failover?"));
  });
});

describe("Ask AI live interview context injection", () => {
  it("injects interview context and live transcript into system message even with custom prompt", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "Implement an LRU cache with O(1) get and put.", { speaker: 0 }),
    ];
    const liveContext = buildAskLiveContext(segments, [
      {
        id: "t1",
        question: "What data structures would you use?",
        answer: "Hash map plus doubly linked list.",
        createdAt: 1,
      },
    ]);

    const bg = buildContextBlock({
      existingBg: "Use TypeScript for coding questions.",
      resumeText: "Staff Frontend/Systems Engineer.",
      jobDescription: "Strong algorithms and TypeScript.",
    });

    const msgs = buildAskThreadOpenAiMessages(
      [
        {
          role: "user",
          text: "Write the clean code for what they just asked.",
        },
      ],
      "My custom terse coach prompt.",
      bg,
      liveContext,
    );

    assert.equal(msgs[0].role, "system");
    const sys = String(msgs[0].content);
    assert.ok(sys.includes("My custom terse coach prompt."));
    assert.ok(sys.includes("Use TypeScript for coding questions."));
    assert.ok(sys.includes("Strong algorithms and TypeScript."));
    assert.ok(sys.includes("[LIVE INTERVIEW TRANSCRIPT (ongoing session)]"));
    assert.ok(sys.includes("LRU cache with O(1) get and put"));
    assert.ok(sys.includes("[RECENT COPILOT Q&A]"));
    assert.equal(msgs[1].role, "user");
    assert.equal(
      msgs[1].content,
      "Write the clean code for what they just asked.",
    );
  });

  it("returns empty live context when no transcript or turns exist", () => {
    assert.equal(buildAskLiveContext([], []), "");
  });
});

describe("regression tests for real-world interview edge cases", () => {
  it("preserves Notes, Resume, and JD even under a tight 120-token budget without overflowing", () => {
    const bg = buildContextBlock({
      existingBg: "Candidate prep notes with key latency metrics. ".repeat(40),
      resumeText:
        "Senior distributed systems engineer built Kafka pipelines. ".repeat(
          150,
        ),
      jobDescription:
        "Requirements: Go, Kubernetes, Postgres, high throughput. ".repeat(80),
    });

    const out = truncateContextForBudget(bg, 120);
    assert.ok(
      encode(out).length <= 120,
      `expected <= 120 tokens, got ${encode(out).length}`,
    );
    assert.ok(out.includes("Candidate prep notes"));
    assert.ok(out.includes("--- RESUME ---"));
    assert.ok(out.includes("--- JOB DESCRIPTION ---"));
  });

  it("splits Deepgram segments with mid-segment word-level speaker transitions", () => {
    const mixed: TranscriptionSegment[] = [
      {
        id: "s1",
        text: "Yeah that makes sense. How would you handle backpressure if Kafka falls behind?",
        words: [
          {
            word: "Yeah",
            punctuated_word: "Yeah",
            start: 0,
            end: 0.3,
            speaker: 0,
          },
          {
            word: "that",
            punctuated_word: "that",
            start: 0.3,
            end: 0.5,
            speaker: 0,
          },
          {
            word: "makes",
            punctuated_word: "makes",
            start: 0.5,
            end: 0.8,
            speaker: 0,
          },
          {
            word: "sense.",
            punctuated_word: "sense.",
            start: 0.8,
            end: 1.0,
            speaker: 0,
          },
          {
            word: "How",
            punctuated_word: "How",
            start: 1.1,
            end: 1.3,
            speaker: 1,
          },
          {
            word: "would",
            punctuated_word: "would",
            start: 1.3,
            end: 1.5,
            speaker: 1,
          },
          {
            word: "you",
            punctuated_word: "you",
            start: 1.5,
            end: 1.6,
            speaker: 1,
          },
          {
            word: "handle",
            punctuated_word: "handle",
            start: 1.6,
            end: 1.9,
            speaker: 1,
          },
          {
            word: "backpressure",
            punctuated_word: "backpressure",
            start: 1.9,
            end: 2.3,
            speaker: 1,
          },
          {
            word: "if",
            punctuated_word: "if",
            start: 2.3,
            end: 2.4,
            speaker: 1,
          },
          {
            word: "Kafka",
            punctuated_word: "Kafka",
            start: 2.4,
            end: 2.7,
            speaker: 1,
          },
          {
            word: "falls",
            punctuated_word: "falls",
            start: 2.7,
            end: 2.9,
            speaker: 1,
          },
          {
            word: "behind?",
            punctuated_word: "behind?",
            start: 2.9,
            end: 3.2,
            speaker: 1,
          },
        ],
        startTime: 0,
        endTime: 3.2,
        speaker: 0,
        isFinal: true,
        timestamp: "2026-01-01T00:00:00.000Z",
      },
    ];

    const formatted = formatDiarizedTranscript(mixed);
    assert.equal(
      formatted,
      [
        "[Speaker 1]: Yeah that makes sense.",
        "[Speaker 2]: How would you handle backpressure if Kafka falls behind?",
      ].join("\n"),
    );

    const focus = extractFocusQuestion(mixed, 0);
    assert.equal(
      focus,
      "How would you handle backpressure if Kafka falls behind?",
    );
  });

  it("does not let candidate stalling overwrite the interviewer's question", () => {
    const segments: TranscriptionSegment[] = [
      seg(
        "s1",
        "We serve 500k RPS with p99 under 5ms. How would you handle a Redis shard failover without dropping traffic?",
        { speaker: 0, startTime: 0, endTime: 5 },
      ),
      seg(
        "s2",
        "That is a really great problem, let me think through the failover trade-offs for a second.",
        { speaker: 1, startTime: 6, endTime: 9 },
      ),
    ];

    const focus = extractFocusQuestion(segments, 0);
    assert.ok(focus.includes("500k RPS"));
    assert.ok(focus.includes("Redis shard failover"));
    assert.ok(!focus.includes("let me think through"));
    assert.equal(detectInterviewQuestion(focus), true);
  });

  it("isolates pause-separated interviewer question turns for undiarized OpenAI STT", () => {
    const segments: TranscriptionSegment[] = [
      seg(
        "s1",
        "In my previous project we migrated from MySQL to Postgres and reduced p99 latency by forty percent.",
        { startTime: 0, endTime: 5 },
      ),
      seg(
        "s2",
        "How would you handle zero-downtime schema migrations on a 2TB table?",
        { startTime: 10, endTime: 14 },
      ),
    ];

    const focus = extractFocusQuestion(segments, 0);
    assert.equal(
      focus,
      "How would you handle zero-downtime schema migrations on a 2TB table?",
    );
  });

  it("detects context-length errors and deduplicates identical questions", () => {
    assert.equal(
      isContextLengthError(
        new Error(
          "AI provider error (HTTP 400): This model's maximum context length is 8192 tokens.",
        ),
      ),
      true,
    );
    assert.equal(
      isContextLengthError(new Error("context_length_exceeded")),
      true,
    );
    assert.equal(
      isContextLengthError(new Error("AI provider error (HTTP 413)")),
      true,
    );
    assert.equal(
      isContextLengthError(
        new Error("Rate limited by your AI provider (HTTP 429)."),
      ),
      false,
    );

    assert.equal(
      isSameInterviewQuestion(
        "How would you design a rate limiter?",
        "  how would you design a rate limiter  ",
      ),
      true,
    );
    assert.equal(
      isSameInterviewQuestion(
        "How would you design a rate limiter?",
        "How would you scale it across regions?",
      ),
      false,
    );
  });
});

describe("response style preferences & inspectable prompt templates", () => {
  it("exports built-in default prompts for Copilot, Summarizer, and Ask AI", () => {
    assert.ok(DEFAULT_COPILOT_PROMPT.includes("acting AS the candidate"));
    assert.ok(
      DEFAULT_SUMMARIZER_PROMPT.includes("meeting and interview note-taker"),
    );
    assert.ok(DEFAULT_ASK_SYSTEM_PROMPT.includes("real-time interview coach"));
    assert.equal(DEFAULT_PROMPTS.copilot, DEFAULT_COPILOT_PROMPT);
    assert.equal(DEFAULT_PROMPTS.summarizer, DEFAULT_SUMMARIZER_PROMPT);
    assert.equal(DEFAULT_PROMPTS.ask, DEFAULT_ASK_SYSTEM_PROMPT);
  });

  it("omits style directives when preferences match defaults", () => {
    assert.equal(
      formatResponseStyleDirectives(DEFAULT_RESPONSE_PREFERENCES, "copilot"),
      "",
    );
    assert.equal(formatResponseStyleDirectives(undefined, "summarizer"), "");
    assert.equal(formatResponseStyleDirectives(null, "ask"), "");
  });

  it("normalizes partial or invalid response preferences safely", () => {
    const normalized = normalizeResponsePreferences({
      answerLength: "invalid",
      tone: "executive",
      answerLanguage: "  Spanish ",
      codingLanguage: "",
    });
    assert.deepEqual(normalized, {
      answerLength: "default",
      tone: "executive",
      answerLanguage: "Spanish",
      codingLanguage: "auto",
    });
  });

  it("appends response style directives after base/custom prompt in Copilot and Summarizer modes", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "How do you implement an LRU cache?", { speaker: 0 }),
    ];
    const prefs = {
      answerLength: "concise" as const,
      tone: "executive" as const,
      answerLanguage: "English",
      codingLanguage: "Python",
    };

    const copilotMsgs = buildSmartCopilotMessages({
      segments,
      personaPrompt: "Staff Engineer resume",
      responsePreferences: prefs,
      flag: "copilot",
    });
    const copilotSys = copilotMsgs[0].content;
    const baseIdx = copilotSys.indexOf(DEFAULT_COPILOT_PROMPT);
    const prefIdx = copilotSys.indexOf("[RESPONSE PREFERENCES]:");
    const ctxIdx = copilotSys.indexOf("[INTERVIEW CONTEXT]:");
    assert.ok(baseIdx === 0);
    assert.ok(prefIdx > baseIdx);
    assert.ok(ctxIdx > prefIdx);
    assert.ok(copilotSys.includes("Concise"));
    assert.ok(copilotSys.includes("Executive"));
    assert.ok(copilotSys.includes("Respond in English"));
    assert.ok(copilotSys.includes("use Python"));

    const customSummarizer = "Summarize in 3 executive bullets.";
    const summarizerMsgs = buildSmartCopilotMessages({
      systemPrompt: customSummarizer,
      segments,
      responsePreferences: {
        answerLength: "detailed",
        tone: "conversational",
        answerLanguage: "French",
        codingLanguage: "auto",
      },
      flag: "summarizer",
    });
    const sumSys = summarizerMsgs[0].content;
    assert.ok(sumSys.startsWith(customSummarizer));
    assert.ok(sumSys.includes("Summary length: Detailed"));
    assert.ok(sumSys.includes("Tone: Conversational"));
    assert.ok(sumSys.includes("Respond in French"));
  });

  it("appends response style directives after base/custom prompt in Ask AI messages", () => {
    const msgs = buildAskThreadOpenAiMessages(
      [{ role: "user", text: "Show me a binary search implementation." }],
      undefined,
      "Senior backend candidate",
      "[LIVE INTERVIEW TRANSCRIPT (ongoing session)]:\n[Speaker 1]: Implement binary search.",
      {
        answerLength: "concise",
        tone: "direct",
        answerLanguage: "English",
        codingLanguage: "Go",
      },
    );
    const sys = String(msgs[0].content);
    const baseIdx = sys.indexOf(DEFAULT_ASK_SYSTEM_PROMPT);
    const prefIdx = sys.indexOf("[RESPONSE PREFERENCES]:");
    const ctxIdx = sys.indexOf("[INTERVIEW CONTEXT]:");
    assert.ok(baseIdx === 0);
    assert.ok(prefIdx > baseIdx);
    assert.ok(ctxIdx > prefIdx);
    assert.ok(sys.includes("Answer length: Concise"));
    assert.ok(sys.includes("Respond in English"));
    assert.ok(sys.includes("use Go"));
  });
});

describe("Deepgram language persistence & query string forwarding", () => {
  it("defaults to language=multi for system pipeline and forwards explicit language for system and mic", () => {
    const defaultSystem = new URLSearchParams(
      buildByokQueryString({
        baseUrl: "https://api.deepgram.com",
        token: "dg-test",
        model: "nova-3",
        pipeline: "system",
      }),
    );
    assert.equal(defaultSystem.get("language"), "multi");
    assert.equal(defaultSystem.get("diarize"), "true");

    const pinnedSystem = new URLSearchParams(
      buildByokQueryString({
        baseUrl: "https://api.deepgram.com",
        token: "dg-test",
        model: "nova-3",
        language: "en-US",
        pipeline: "system",
      }),
    );
    assert.equal(pinnedSystem.get("language"), "en-US");

    const defaultMic = new URLSearchParams(
      buildByokQueryString({
        baseUrl: "https://api.deepgram.com",
        token: "dg-test",
        model: "nova-3",
        pipeline: "mic",
      }),
    );
    assert.equal(defaultMic.get("language"), null);

    const pinnedMic = new URLSearchParams(
      buildByokQueryString({
        baseUrl: "https://api.deepgram.com",
        token: "dg-test",
        model: "nova-3",
        language: "es",
        pipeline: "mic",
      }),
    );
    assert.equal(pinnedMic.get("language"), "es");
  });

  it("persists and exposes deepgram.language through mergeByokPartial and buildMaskedByokStatus", () => {
    const merged = mergeByokPartial(
      {},
      {
        sttProvider: "deepgram",
        deepgram: {
          token: "dg-secret-1234",
          baseUrl: "https://api.deepgram.com",
          model: "nova-3",
          language: "en",
        },
      },
    );
    assert.equal(merged.ok, true);
    if (!merged.ok) return;
    assert.equal(merged.next.deepgram?.language, "en");

    const status = buildMaskedByokStatus(merged.next, false);
    assert.equal(status.deepgram?.language, "en");
  });
});

describe("dual-channel speaker roles & Auto-Answer filtering", () => {
  it("resolves Interviewer and Me roles deterministically from audioChannel and speakerRole", () => {
    const interviewerSeg = seg(
      "sys-1",
      "How would you design a rate limiter?",
      {
        audioChannel: "system",
        speakerRole: "interviewer",
      },
    );
    const candidateSeg = seg(
      "mic-1",
      "Should I optimize for latency or consistency?",
      {
        audioChannel: "mic",
        speakerRole: "candidate",
      },
    );
    const channelOnlyMic = seg("mic-2", "Let me clarify the requirements.", {
      audioChannel: "mic",
    });
    const legacySeg = seg("leg-1", "Legacy diarized segment.", { speaker: 0 });

    assert.equal(resolveSegmentSpeakerRole(interviewerSeg), "interviewer");
    assert.equal(resolveSegmentSpeakerRole(candidateSeg), "candidate");
    assert.equal(resolveSegmentSpeakerRole(channelOnlyMic), "candidate");
    assert.equal(resolveSegmentSpeakerRole(legacySeg), null);

    assert.equal(isInterviewerSegment(interviewerSeg), true);
    assert.equal(isCandidateSegment(candidateSeg), true);
    assert.equal(isInterviewerSegment(candidateSeg), false);
    assert.equal(isInterviewerSegment(legacySeg), true);

    assert.equal(getSegmentSpeakerLabel(interviewerSeg), "Interviewer");
    assert.equal(getSegmentSpeakerLabel(candidateSeg), "Me");
    assert.equal(getSegmentSpeakerLabel(legacySeg), "Speaker 1");
  });

  it("never triggers Auto-Answer when the candidate speaks a question into the mic", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "How would you design a rate limiter across regions?", {
        audioChannel: "system",
        speakerRole: "interviewer",
      }),
      seg(
        "2",
        "Could you clarify whether we need strict global consistency or eventual consistency?",
        {
          audioChannel: "mic",
          speakerRole: "candidate",
        },
      ),
    ];

    // After answering segment 0 (cursor = 1), only the candidate question is unread.
    assert.equal(extractAutoAnswerQuestion(segments, 1), "");

    // Candidate-only session never triggers Auto-Answer either.
    assert.equal(extractAutoAnswerQuestion([segments[1]], 0), "");
  });

  it("triggers Auto-Answer for unread interviewer questions even when candidate spoke earlier", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "I previously built a Go service handling 100k RPS.", {
        audioChannel: "mic",
        speakerRole: "candidate",
      }),
      seg(
        "2",
        "How would you handle cross-region failover without data loss?",
        {
          audioChannel: "system",
          speakerRole: "interviewer",
        },
      ),
    ];

    const question = extractAutoAnswerQuestion(segments, 0);
    assert.equal(
      question,
      "How would you handle cross-region failover without data loss?",
    );
  });

  it("formats dual-channel transcripts with Interviewer and Me prefixes for prompts, summaries, and Markdown export", () => {
    const segments: TranscriptionSegment[] = [
      seg("1", "Thanks for joining today.", {
        startTime: 14,
        audioChannel: "system",
        speakerRole: "interviewer",
      }),
      seg("2", "Happy to be here.", {
        startTime: 22,
        audioChannel: "mic",
        speakerRole: "candidate",
      }),
      seg("3", "How would you design a rate limiter?", {
        startTime: 45,
        audioChannel: "system",
        speakerRole: "interviewer",
      }),
    ];

    // Filtering for display preserves the original array for export/summary.
    const interviewerOnly = filterInterviewerSegments(segments);
    assert.equal(interviewerOnly.length, 2);
    assert.equal(segments.length, 3);

    const diarized = formatDiarizedTranscript(segments);
    assert.equal(
      diarized,
      [
        "[Interviewer]: Thanks for joining today.",
        "[Me]: Happy to be here.",
        "[Interviewer]: How would you design a rate limiter?",
      ].join("\n"),
    );

    const md = formatTranscriptMarkdown(segments);
    assert.ok(
      md.includes("- `00:14` **Interviewer**: Thanks for joining today."),
    );
    assert.ok(md.includes("- `00:22` **Me**: Happy to be here."));
    assert.ok(
      md.includes(
        "- `00:45` **Interviewer**: How would you design a rate limiter?",
      ),
    );
  });
});

function createMemoryStorage(): SessionStorageAdapter {
  const map = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return map.get(key) as T | undefined;
    },
    async set(key: string, value: unknown) {
      map.set(key, structuredClone(value));
    },
    async del(key: string) {
      map.delete(key);
    },
  };
}

describe("session snapshot archiving, 8-second undo rollback, and debrief", () => {
  it("skips creating a snapshot for completely empty sessions", () => {
    assert.equal(
      hasSessionSnapshotData({
        segments: [],
        turns: [],
        askMessages: [],
        completion: "   ",
      }),
      false,
    );
    assert.equal(
      createSessionSnapshot({
        segments: [],
        turns: [],
        askMessages: [],
        completion: "",
      }),
      null,
    );
  });

  it("serializes and deserializes full session snapshots with transcript, turns, Ask AI, and completion", () => {
    const segments: TranscriptionSegment[] = [
      seg("s1", "How would you partition the metadata store?", {
        speaker: 0,
        startTime: 10,
        endTime: 14,
      }),
      seg("s2", "I would use consistent hashing with virtual nodes.", {
        speaker: 1,
        startTime: 15,
        endTime: 20,
      }),
    ];
    const turns: CopilotTurn[] = [
      {
        id: "t1",
        question: "How would you partition the metadata store?",
        answer: "Use consistent hashing with virtual nodes and a WAL.",
        createdAt: 1700000001000,
        kind: "copilot",
      },
    ];
    const askMessages: ArchivedAskMessage[] = [
      {
        id: "m1",
        role: "user",
        text: "Compare virtual nodes vs range partitioning",
        ts: 1700000002000,
      },
      {
        id: "m2",
        role: "assistant",
        text: "Virtual nodes smooth hot shards; range partitioning helps scans.",
        ts: 1700000003000,
      },
    ];

    const snapshot = createSessionSnapshot({
      id: "snap-1",
      archivedAt: 1700000005000,
      reason: "new-session",
      segments,
      turns,
      askMessages,
      completion: "Use consistent hashing with virtual nodes and a WAL.",
      focusedQuestion: "How would you partition the metadata store?",
      answerCursorIndex: 2,
    });

    assert.ok(snapshot);
    assert.equal(snapshot.id, "snap-1");
    assert.equal(snapshot.title, "How would you partition the metadata store?");

    const serialized = serializeSessionSnapshot(snapshot);
    const restored = deserializeSessionSnapshot(serialized);
    assert.ok(restored);
    assert.deepEqual(restored.segments, segments);
    assert.deepEqual(restored.turns, turns);
    assert.deepEqual(restored.askMessages, askMessages);
    assert.equal(
      restored.completion,
      "Use consistent hashing with virtual nodes and a WAL.",
    );
    assert.equal(
      restored.focusedQuestion,
      "How would you partition the metadata store?",
    );
    assert.equal(restored.answerCursorIndex, 2);
  });

  it("persists, lists newest-first, updates debrief, deletes, and handles storage failures non-fatally", async () => {
    const storage = createMemoryStorage();
    const older = createSessionSnapshot({
      id: "sess-old",
      title: "Behavioral Loop - Hiring Manager",
      archivedAt: 1700000001000,
      segments: [
        seg("s1", "Tell me about a conflict you resolved.", { speaker: 0 }),
      ],
      turns: [],
      askMessages: [],
      completion: "",
    });
    const newer = createSessionSnapshot({
      id: "sess-new",
      title: "System Design - Staff Backend",
      archivedAt: 1700000009000,
      segments: [seg("s2", "Design a global rate limiter.", { speaker: 0 })],
      turns: [],
      askMessages: [],
      completion: "Use token bucket backed by Redis Lua scripts.",
    });
    assert.ok(older && newer);

    const r1 = await saveArchivedSession(older, storage);
    const r2 = await saveArchivedSession(newer, storage);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);

    const listed = await loadArchivedSessions(storage);
    assert.equal(listed.length, 2);
    assert.equal(listed[0].id, "sess-new");
    assert.equal(listed[1].id, "sess-old");

    const debrief = parseDebriefMarkdown(`
## Key Moments
- Evaluated consistent hashing with virtual nodes.
- Justified eventual consistency with vector clocks.

## Strengths
- Clear QPS and storage math early in the session.

## Gaps
- Spent less time on SLO alerting thresholds.

## Follow-Up Items
- [ ] Review multi-region active-active conflict resolution.
- [x] Practice 2-minute tail-latency walkthrough.
`);
    const upd = await updateArchivedSession("sess-new", { debrief }, storage);
    assert.equal(upd.ok, true);
    const afterUpdate = await loadArchivedSessions(storage);
    assert.equal(afterUpdate[0].debrief?.keyMoments.length, 2);
    assert.equal(afterUpdate[0].debrief?.strengths.length, 1);
    assert.equal(afterUpdate[0].debrief?.gaps.length, 1);
    assert.equal(afterUpdate[0].debrief?.followUpItems.length, 2);
    assert.equal(afterUpdate[0].debrief?.followUpItems[0].checked, false);
    assert.equal(afterUpdate[0].debrief?.followUpItems[1].checked, true);

    const delRes = await deleteArchivedSession("sess-old", storage);
    assert.equal(delRes.ok, true);
    assert.equal(delRes.sessions.length, 1);
    assert.equal(delRes.sessions[0].id, "sess-new");

    const failingStorage: SessionStorageAdapter = {
      async get<T>() {
        return [] as unknown as T;
      },
      async set() {
        throw new Error("QuotaExceededError");
      },
      async del() {
        throw new Error("QuotaExceededError");
      },
    };
    const failedSave = await saveArchivedSession(newer, failingStorage);
    assert.equal(failedSave.ok, false);
    assert.ok(failedSave.error instanceof Error);
  });

  it("supports 8-second undo rollback within window and expires after 8 seconds", () => {
    let clock = 10_000;
    let scheduledFn: (() => void) | null = null;
    let scheduledMs = 0;
    let expiredCount = 0;

    const manager = createUndoRollbackManager(
      () => clock,
      (fn, ms) => {
        scheduledFn = fn;
        scheduledMs = ms;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      () => {
        scheduledFn = null;
      },
    );

    const snapshot = createSessionSnapshot({
      id: "undo-snap",
      segments: [seg("s1", "Explain Raft leader election.", { speaker: 0 })],
      turns: [
        {
          id: "t1",
          question: "Explain Raft leader election.",
          answer: "Randomized election timeouts prevent split votes.",
          createdAt: 10_000,
          kind: "copilot",
        },
      ],
      askMessages: [
        { id: "a1", role: "user", text: "What about pre-vote?", ts: 10_001 },
      ],
      completion: "Randomized election timeouts prevent split votes.",
    });
    assert.ok(snapshot);

    manager.schedule(snapshot, {
      scope: "full",
      persistedToArchive: true,
      onExpire: () => {
        expiredCount++;
      },
    });
    assert.equal(scheduledMs, SESSION_UNDO_WINDOW_MS);
    assert.equal(SESSION_UNDO_WINDOW_MS, 8_000);

    // Undo at t + 5s restores the full snapshot
    clock += 5_000;
    const restored = manager.undo();
    assert.ok(restored);
    assert.equal(restored.snapshot.id, "undo-snap");
    assert.equal(restored.snapshot.segments.length, 1);
    assert.equal(restored.snapshot.turns.length, 1);
    assert.equal(restored.snapshot.askMessages.length, 1);
    assert.equal(manager.getPending(), null);

    // Schedule again and let 8s elapse
    manager.schedule(snapshot, {
      scope: "full",
      persistedToArchive: false,
      onExpire: () => {
        expiredCount++;
      },
    });
    clock += 8_001;
    assert.equal(manager.undo(), null);

    // Schedule and trigger timer expiry callback
    manager.schedule(snapshot, {
      scope: "transcript-only",
      persistedToArchive: true,
      onExpire: () => {
        expiredCount++;
      },
    });
    assert.ok(scheduledFn);
    (scheduledFn as () => void)();
    assert.equal(expiredCount, 1);
    assert.equal(manager.getPending(), null);
  });

  it("supports pausing, resuming, extending, and disabling the undo rollback timeout", () => {
    let clock = 10_000;
    let scheduledFn: (() => void) | null = null;
    let scheduledMs = 0;
    let cancelCount = 0;
    let expiredCount = 0;

    const manager = createUndoRollbackManager(
      () => clock,
      (fn, ms) => {
        scheduledFn = fn;
        scheduledMs = ms;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      () => {
        scheduledFn = null;
        cancelCount++;
      },
    );

    const snapshot = createSessionSnapshot({
      id: "undo-pausable",
      segments: [seg("s1", "Explain Raft consensus.", { speaker: 0 })],
      turns: [],
      askMessages: [],
      completion: "Leader election and log replication.",
    });
    assert.ok(snapshot);

    const initial = manager.schedule(snapshot, {
      scope: "full",
      persistedToArchive: true,
      onExpire: () => {
        expiredCount++;
      },
    });
    assert.equal(initial.windowMs, SESSION_UNDO_WINDOW_MS);
    assert.equal(initial.remainingMs, SESSION_UNDO_WINDOW_MS);
    assert.equal(initial.paused, false);
    assert.equal(initial.timeoutDisabled, false);
    assert.equal(scheduledMs, SESSION_UNDO_WINDOW_MS);

    // Pause at t + 3s -> 5s remaining, timer cleared, does not expire while paused
    clock += 3_000;
    const paused = manager.pause();
    assert.ok(paused);
    assert.equal(paused.paused, true);
    assert.equal(paused.remainingMs, 5_000);
    assert.equal(scheduledFn, null);
    assert.equal(cancelCount, 1);

    // Advance clock by 60s while paused -> still pending and not expired
    clock += 60_000;
    assert.equal(manager.getPending()?.snapshot.id, "undo-pausable");
    assert.equal(expiredCount, 0);

    // Resume -> re-schedules timer for the remaining 5s
    const resumed = manager.resume();
    assert.ok(resumed);
    assert.equal(resumed.paused, false);
    assert.equal(resumed.remainingMs, 5_000);
    assert.equal(resumed.expiresAt, clock + 5_000);
    assert.equal(scheduledMs, 5_000);
    assert.ok(scheduledFn);

    // Extend by default (10x = 80s) after 1s elapsed -> 84s remaining
    clock += 1_000;
    const extended = manager.extend();
    assert.ok(extended);
    assert.equal(SESSION_UNDO_EXTEND_MS, SESSION_UNDO_WINDOW_MS * 10);
    assert.equal(extended.remainingMs, 4_000 + SESSION_UNDO_EXTEND_MS);
    assert.equal(scheduledMs, 4_000 + SESSION_UNDO_EXTEND_MS);
    assert.ok(extended.remainingMs >= SESSION_UNDO_WINDOW_MS * 10);

    // Disable timeout -> cancels timer, never expires even after huge clock jump
    const disabled = manager.disableTimeout();
    assert.ok(disabled);
    assert.equal(disabled.timeoutDisabled, true);
    assert.equal(disabled.paused, false);
    assert.equal(disabled.expiresAt, Number.POSITIVE_INFINITY);
    assert.equal(scheduledFn, null);

    clock += 1_000_000;
    assert.equal(manager.getPending()?.snapshot.id, "undo-pausable");
    const undone = manager.undo();
    assert.ok(undone);
    assert.equal(undone.snapshot.id, "undo-pausable");
    assert.equal(manager.getPending(), null);
    assert.equal(expiredCount, 0);
  });

  it("builds structured debrief prompts including transcript, Q&A turns, and Ask AI thread", () => {
    const messages = buildDebriefPromptMessages({
      personaPrompt: "Target role: Staff Backend Engineer.",
      segments: [
        seg("s1", "How do you handle hot keys in Redis?", { speaker: 0 }),
        seg("s2", "Local L1 cache plus key salting.", { speaker: 1 }),
      ],
      turns: [
        {
          id: "t1",
          question: "How do you handle hot keys in Redis?",
          answer: "Use local read-through caching and read replicas.",
          createdAt: 1,
          kind: "copilot",
        },
      ],
      askMessages: [
        {
          id: "a1",
          role: "user",
          text: "What TTL should L1 cache use?",
          ts: 2,
        },
      ],
    });

    assert.equal(messages[0].role, "system");
    assert.ok(messages[0].content.includes("## Key Moments"));
    assert.ok(messages[0].content.includes("## Strengths"));
    assert.ok(messages[0].content.includes("## Gaps"));
    assert.ok(messages[0].content.includes("## Follow-Up Items"));
    assert.ok(messages[0].content.includes("Staff Backend Engineer"));

    const userMsg = messages[messages.length - 1];
    assert.equal(userMsg.role, "user");
    assert.ok(userMsg.content.includes("hot keys in Redis"));
    assert.ok(userMsg.content.includes("[COPILOT Q&A TURNS]"));
    assert.ok(userMsg.content.includes("[ASK AI THREAD]"));
  });
});

describe("bounded token caching and incremental turn windowing", () => {
  it("invokes gpt-tokenizer encode only on newly added segments across repeat 600-segment submits", () => {
    clearTokenCountCache();
    clearTruncateContextCache();
    clearGroupedTurnsCache();

    const baseSegments: TranscriptionSegment[] = Array.from(
      { length: 600 },
      (_, i) =>
        seg(
          `seg-${i}`,
          i % 30 === 0
            ? `Constraint ${i}: p99 latency must stay under 20ms at 100k RPS. How would you handle failover?`
            : `Transcript discussion segment number ${i} about distributed systems reliability and observability.`,
          {
            speaker: i % 2,
            startTime: i * 2,
            endTime: i * 2 + 1.5,
            isFinal: true,
          },
        ),
    );
    const persona = buildContextBlock({
      existingBg: "Focus on distributed systems and low-latency architectures.",
      resumeText:
        "Staff Engineer at Acme Corp. Built high-throughput Kafka and Postgres pipelines. ".repeat(
          20,
        ),
      jobDescription:
        "Principal Backend Engineer working on Go, Kubernetes, and multi-region failover. ".repeat(
          10,
        ),
    });
    const qaTurns: CopilotTurn[] = Array.from({ length: 6 }, (_, i) => ({
      id: `qa-${i}`,
      question: `Prior question ${i}: How did you optimize tail latency?`,
      answer: `Prior answer ${i}: Added connection pooling and async batching.`,
      createdAt: i + 1,
      kind: "copilot",
    }));

    const encodedInputs: string[] = [];
    setTokenEncoderForTesting((text) => {
      encodedInputs.push(text);
      return encode(text);
    });

    try {
      // 1. Cold call for buildSmartCopilotMessages (default & compact) and buildAskLiveContext
      const firstCopilot = buildSmartCopilotMessages({
        personaPrompt: persona,
        segments: baseSegments,
        turns: qaTurns,
        answerCursorIndex: 598,
        flag: "copilot",
      });
      const firstCompact = buildSmartCopilotMessages({
        personaPrompt: persona,
        segments: baseSegments,
        turns: qaTurns,
        answerCursorIndex: 598,
        maxContextTokens: COMPACT_CONTEXT_TOKENS,
        flag: "copilot",
      });
      const firstAsk = buildAskLiveContext(baseSegments, qaTurns);

      assert.ok(encodedInputs.length > 0);
      assert.ok(firstCopilot.length >= 2);
      assert.ok(firstCompact.length >= 2);
      assert.ok(firstAsk.includes("[LIVE INTERVIEW TRANSCRIPT"));

      // 2. Second call on the exact same 600-segment transcript: 0 encode calls
      encodedInputs.length = 0;
      const secondCopilot = buildSmartCopilotMessages({
        personaPrompt: persona,
        segments: baseSegments,
        turns: qaTurns,
        answerCursorIndex: 598,
        flag: "copilot",
      });
      const secondCompact = buildSmartCopilotMessages({
        personaPrompt: persona,
        segments: baseSegments,
        turns: qaTurns,
        answerCursorIndex: 598,
        maxContextTokens: COMPACT_CONTEXT_TOKENS,
        flag: "copilot",
      });
      const secondAsk = buildAskLiveContext(baseSegments, qaTurns);

      assert.equal(
        encodedInputs.length,
        0,
        `expected 0 encode calls on identical 600-segment repeat, got ${encodedInputs.length}`,
      );
      assert.deepEqual(secondCopilot, firstCopilot);
      assert.deepEqual(secondCompact, firstCompact);
      assert.equal(secondAsk, firstAsk);

      // 3. Append 2 new segments: encode is invoked ONLY for the newly added segments
      const appendedSegments: TranscriptionSegment[] = [
        ...baseSegments,
        seg(
          "seg-600",
          "Brand new interviewer follow-up: how would you shard the write path?",
          { speaker: 0, startTime: 1200, endTime: 1202, isFinal: true },
        ),
        seg(
          "seg-601",
          "Brand new candidate response: I would partition by tenant ID with consistent hashing.",
          { speaker: 1, startTime: 1203, endTime: 1205, isFinal: true },
        ),
      ];

      encodedInputs.length = 0;
      buildSmartCopilotMessages({
        personaPrompt: persona,
        segments: appendedSegments,
        turns: qaTurns,
        answerCursorIndex: 600,
        flag: "copilot",
      });
      buildAskLiveContext(appendedSegments, qaTurns);

      assert.ok(
        encodedInputs.length > 0,
        "expected encode to run for newly added segments",
      );
      for (const input of encodedInputs) {
        assert.ok(
          input.includes("Brand new interviewer follow-up") ||
            input.includes("Brand new candidate response"),
          `unexpected encode call for previously cached text: ${input.slice(0, 80)}`,
        );
      }
    } finally {
      setTokenEncoderForTesting();
    }
  });

  it("enforces entry-count and byte ceilings across token, context, and turn caches", () => {
    // 1. Generic BoundedLruCache eviction on both maxEntries and maxBytes
    const smallCache = new BoundedLruCache<number>({
      maxEntries: 3,
      maxBytes: 240,
    });
    smallCache.set("a", 1, 8);
    smallCache.set("b", 2, 8);
    smallCache.set("c", 3, 8);
    assert.equal(smallCache.stats().entries, 3);
    // Refresh "a" so "b" becomes least recently used
    assert.equal(smallCache.get("a"), 1);
    smallCache.set("d", 4, 8);
    assert.equal(smallCache.stats().entries, 3);
    assert.equal(smallCache.get("b"), undefined);
    assert.equal(smallCache.get("a"), 1);
    // Oversized single entry is not stored and never breaks byte ceiling
    smallCache.set("x".repeat(500), 99, 8);
    assert.ok(smallCache.stats().bytes <= 240);

    // 2. Shared countTokens cache stays bounded after exceeding max entries
    clearTokenCountCache();
    const totalTokenInserts = TOKEN_COUNT_CACHE_MAX_ENTRIES + 250;
    for (let i = 0; i < totalTokenInserts; i++) {
      const sample = `Unique token cache sample entry number ${i}`;
      const count = countTokens(sample);
      if (i === 0 || i === totalTokenInserts - 1) {
        assert.equal(count, encode(sample).length);
      }
    }
    const tokenStats = getTokenCountCacheStats();
    assert.ok(tokenStats.entries <= TOKEN_COUNT_CACHE_MAX_ENTRIES);
    assert.ok(tokenStats.bytes <= TOKEN_COUNT_CACHE_MAX_BYTES);

    // Fallback matches Math.ceil(text.length / 4) on tokenizer errors
    setTokenEncoderForTesting(() => {
      throw new Error("simulated tokenizer failure");
    });
    try {
      assert.equal(countTokens("abcdefghij"), Math.ceil(10 / 4));
    } finally {
      setTokenEncoderForTesting();
    }

    // 3. truncateContextForBudget memoization cache stays bounded after exceeding max entries
    clearTruncateContextCache();
    const totalContextInserts = TRUNCATE_CONTEXT_CACHE_MAX_ENTRIES + 40;
    for (let i = 0; i < totalContextInserts; i++) {
      truncateContextForBudget(`Interview background notes ${i}`, 500);
    }
    const ctxStats = getTruncateContextCacheStats();
    assert.ok(ctxStats.entries <= TRUNCATE_CONTEXT_CACHE_MAX_ENTRIES);
    assert.ok(ctxStats.bytes <= TRUNCATE_CONTEXT_CACHE_MAX_BYTES);

    // 4. Finalized speaker-turn prefix cache stays bounded and handles interim updates
    clearGroupedTurnsCache();
    for (
      let session = 0;
      session < FINALIZED_TURNS_CACHE_MAX_ENTRIES + 5;
      session++
    ) {
      const sessionSegs: TranscriptionSegment[] = [
        seg(`s${session}-1`, `Session ${session} intro.`, { speaker: 0 }),
        seg(`s${session}-2`, `Session ${session} follow-up.`, { speaker: 0 }),
        seg(`s${session}-3`, `Interim words...`, {
          speaker: 1,
          isFinal: false,
        }),
      ];
      const turnsWithInterim = groupIntoSpeakerTurns(sessionSegs, true);
      assert.equal(turnsWithInterim.length, 2);
      assert.equal(
        turnsWithInterim[0].text,
        `Session ${session} intro. Session ${session} follow-up.`,
      );
      assert.equal(turnsWithInterim[1].text, "Interim words...");

      const turnsFinalOnly = groupIntoSpeakerTurns(sessionSegs, false);
      assert.equal(turnsFinalOnly.length, 1);
    }
    const turnStats = getGroupedTurnsCacheStats();
    assert.ok(turnStats.entries <= FINALIZED_TURNS_CACHE_MAX_ENTRIES);
    assert.ok(turnStats.bytes <= turnStats.maxBytes);
  });

  it("preserves resume-session archive reason across snapshot serialization and deserialization", () => {
    const snapshot = createSessionSnapshot({
      reason: "resume-session",
      segments: [seg("s1", "Tell me about a system you scaled.")],
      turns: [],
      askMessages: [],
      completion: "I scaled a distributed queue.",
    });
    assert.ok(snapshot, "non-empty live session should create a snapshot");
    assert.equal(snapshot.reason, "resume-session");

    const serialized = serializeSessionSnapshot(snapshot);
    const deserialized = deserializeSessionSnapshot(serialized);
    assert.ok(deserialized);
    assert.equal(deserialized.reason, "resume-session");
  });
});

interface InstrumentedStorage {
  adapter: SessionStorageAdapter;
  map: Map<string, unknown>;
  reads: string[];
  writes: string[];
  deletes: string[];
  bytesRead: number;
  bytesWritten: number;
  ops: Array<{ op: "get" | "set" | "del"; key: string }>;
  resetStats: () => void;
}

function createInstrumentedStorage(options?: {
  failSetKeys?: Set<string>;
}): InstrumentedStorage {
  const map = new Map<string, unknown>();
  const state: InstrumentedStorage = {
    map,
    reads: [],
    writes: [],
    deletes: [],
    bytesRead: 0,
    bytesWritten: 0,
    ops: [],
    resetStats() {
      state.reads.length = 0;
      state.writes.length = 0;
      state.deletes.length = 0;
      state.bytesRead = 0;
      state.bytesWritten = 0;
      state.ops.length = 0;
    },
    adapter: {
      async get<T>(key: string) {
        state.reads.push(key);
        state.ops.push({ op: "get", key });
        const value = map.get(key);
        if (value !== undefined) {
          state.bytesRead += JSON.stringify(value).length;
        }
        return value as T | undefined;
      },
      async set(key: string, value: unknown) {
        state.writes.push(key);
        state.ops.push({ op: "set", key });
        if (options?.failSetKeys?.has(key)) {
          throw new Error(`Injected set failure for ${key}`);
        }
        const serialized = JSON.stringify(value);
        state.bytesWritten += serialized.length;
        map.set(key, JSON.parse(serialized));
      },
      async del(key: string) {
        state.deletes.push(key);
        state.ops.push({ op: "del", key });
        map.delete(key);
      },
    },
  };
  return state;
}

describe("split archive v2 metadata index, per-session keys, migration, and O(1) I/O", () => {
  it("strips per-word words arrays inside normalizeSegments on snapshot creation, deserialization, and save", async () => {
    const segWithWords: TranscriptionSegment = {
      id: "seg-w1",
      text: "Design a distributed lock manager.",
      words: [
        {
          word: "Design",
          punctuated_word: "Design",
          start: 0,
          end: 0.3,
          speaker: 0,
        },
        { word: "a", punctuated_word: "a", start: 0.3, end: 0.4, speaker: 0 },
        {
          word: "distributed",
          punctuated_word: "distributed",
          start: 0.4,
          end: 0.9,
          speaker: 0,
        },
        {
          word: "lock",
          punctuated_word: "lock",
          start: 0.9,
          end: 1.2,
          speaker: 0,
        },
        {
          word: "manager.",
          punctuated_word: "manager.",
          start: 1.2,
          end: 1.6,
          speaker: 0,
        },
      ],
      startTime: 0,
      endTime: 1.6,
      speaker: 0,
      isFinal: true,
      timestamp: "2026-01-01T00:00:00.000Z",
    };

    const snap = createSessionSnapshot({
      id: "strip-words-1",
      archivedAt: 1700000010000,
      segments: [segWithWords],
      turns: [],
      askMessages: [],
      completion: "",
    });
    assert.ok(snap);
    assert.deepEqual(snap.segments[0].words, []);

    // Even raw deserialized v1 payload with populated words gets stripped.
    const rawWithWords = { ...snap, segments: [segWithWords] };
    const deserialized = deserializeSessionSnapshot(rawWithWords);
    assert.ok(deserialized);
    assert.deepEqual(deserialized.segments[0].words, []);

    const storage = createInstrumentedStorage();
    const saveRes = await saveArchivedSession(rawWithWords, storage.adapter);
    assert.equal(saveRes.ok, true);
    const loaded = await loadArchivedSession("strip-words-1", storage.adapter);
    assert.ok(loaded);
    assert.deepEqual(loaded.segments[0].words, []);
  });

  it("stores compact metadata in v2 index and full payload under per-session key", async () => {
    const storage = createInstrumentedStorage();
    const snap = createSessionSnapshot({
      id: "meta-1",
      title: "Staff Infra Loop",
      archivedAt: 1700000020000,
      reason: "manual",
      segments: [
        seg("s1", "Tell me about Raft consensus.", {
          startTime: 0,
          endTime: 12,
        }),
        seg("s2", "Leader election uses randomized timeouts.", {
          startTime: 13,
          endTime: 45.5,
        }),
      ],
      turns: [
        {
          id: "t1",
          question: "Explain Raft log replication",
          answer: "Leader appends entries and replicates to a majority.",
          createdAt: 1700000020001,
          kind: "copilot",
        },
        {
          id: "t2",
          question: "Summary",
          answer: "Covered Raft consensus.",
          createdAt: 1700000020002,
          kind: "summarizer",
        },
      ],
      askMessages: [
        {
          id: "a1",
          role: "user",
          text: "What about pre-vote?",
          ts: 1700000020003,
        },
      ],
      completion: "Leader appends entries.",
    });
    assert.ok(snap);

    const res = await saveArchivedSession(snap, storage.adapter);
    assert.equal(res.ok, true);
    assert.equal(storage.map.has(LEGACY_ARCHIVED_SESSIONS_KEY), false);
    assert.equal(storage.map.has(ARCHIVE_INDEX_KEY), true);
    assert.equal(storage.map.has(archivedSessionItemKey("meta-1")), true);

    const index = await loadArchivedSessionIndex(storage.adapter);
    assert.equal(index.length, 1);
    assert.deepEqual(index[0], {
      id: "meta-1",
      title: "Staff Infra Loop",
      archivedAt: 1700000020000,
      reason: "manual",
      segmentCount: 2,
      turnCount: 1,
      askMessageCount: 1,
      hasDebrief: false,
      durationMs: 45500,
      searchSnippet: buildSessionMeta(snap).searchSnippet,
    });
    assert.ok(index[0].searchSnippet.includes("Raft log replication"));
  });

  it("migrates legacy ric.sessions.archive.v1 into v2 keys before deleting v1, preserving all data", async () => {
    const storage = createInstrumentedStorage();
    const debrief = parseDebriefMarkdown(`
## Key Moments
- Designed multi-region failover.
## Follow-Up Items
- [ ] Review CRDT merge semantics.
- [x] Practice latency math.
`);
    const legacySessions: ArchivedSessionSnapshot[] = [
      {
        id: "leg-1",
        title: "Legacy Session One",
        archivedAt: 1700000100000,
        reason: "new-session",
        segments: [
          {
            ...seg("s1", "Explain sharding.", { startTime: 0, endTime: 30 }),
            words: [
              {
                word: "Explain",
                punctuated_word: "Explain",
                start: 0,
                end: 0.5,
              },
            ],
          },
        ],
        turns: [
          {
            id: "t1",
            question: "Explain sharding.",
            answer: "Use consistent hashing.",
            createdAt: 1700000100001,
            kind: "copilot",
          },
        ],
        askMessages: [
          {
            id: "a1",
            role: "user",
            text: "Compare range vs hash sharding",
            ts: 1700000100002,
          },
        ],
        completion: "Use consistent hashing.",
        debrief,
      },
      {
        id: "leg-2",
        title: "Legacy Session Two",
        archivedAt: 1700000200000,
        reason: "clear-transcript",
        segments: [
          seg("s2", "Behavioral round.", { startTime: 0, endTime: 60 }),
        ],
        turns: [],
        askMessages: [],
        completion: "",
        debrief: null,
      },
    ];

    storage.map.set(LEGACY_ARCHIVED_SESSIONS_KEY, legacySessions);
    storage.resetStats();

    const index = await loadArchivedSessionIndex(storage.adapter);
    assert.equal(index.length, 2);
    assert.equal(index[0].id, "leg-2");
    assert.equal(index[1].id, "leg-1");
    assert.equal(index[1].hasDebrief, true);

    // Verify legacy key was deleted ONLY AFTER both item keys and the v2 index were written.
    const item1WriteIdx = storage.ops.findIndex(
      (o) => o.op === "set" && o.key === archivedSessionItemKey("leg-1"),
    );
    const item2WriteIdx = storage.ops.findIndex(
      (o) => o.op === "set" && o.key === archivedSessionItemKey("leg-2"),
    );
    const indexWriteIdx = storage.ops.findIndex(
      (o) => o.op === "set" && o.key === ARCHIVE_INDEX_KEY,
    );
    const legacyDelIdx = storage.ops.findIndex(
      (o) => o.op === "del" && o.key === LEGACY_ARCHIVED_SESSIONS_KEY,
    );
    assert.ok(item1WriteIdx >= 0 && item2WriteIdx >= 0);
    assert.ok(indexWriteIdx > item1WriteIdx && indexWriteIdx > item2WriteIdx);
    assert.ok(legacyDelIdx > indexWriteIdx);
    assert.equal(storage.map.has(LEGACY_ARCHIVED_SESSIONS_KEY), false);

    // Verify migrated payload preserved everything and stripped words.
    const migrated1 = await loadArchivedSession("leg-1", storage.adapter);
    assert.ok(migrated1);
    assert.equal(migrated1.title, "Legacy Session One");
    assert.deepEqual(migrated1.segments[0].words, []);
    assert.equal(migrated1.turns.length, 1);
    assert.equal(migrated1.askMessages.length, 1);
    assert.equal(migrated1.debrief?.followUpItems.length, 2);
    assert.equal(migrated1.debrief?.followUpItems[1].checked, true);
  });

  it("does not delete legacy ric.sessions.archive.v1 if any migration write fails", async () => {
    const legacySessions: ArchivedSessionSnapshot[] = [
      {
        id: "mig-a",
        title: "Session A",
        archivedAt: 1700000100000,
        reason: "new-session",
        segments: [seg("s1", "First")],
        turns: [],
        askMessages: [],
        completion: "",
      },
      {
        id: "mig-b",
        title: "Session B",
        archivedAt: 1700000200000,
        reason: "new-session",
        segments: [seg("s2", "Second")],
        turns: [],
        askMessages: [],
        completion: "",
      },
    ];

    // Failure during per-session item write
    const failItemStorage = createInstrumentedStorage({
      failSetKeys: new Set([archivedSessionItemKey("mig-a")]),
    });
    failItemStorage.map.set(LEGACY_ARCHIVED_SESSIONS_KEY, legacySessions);
    const res1 = await loadArchivedSessionIndex(failItemStorage.adapter);
    assert.deepEqual(res1, []);
    assert.equal(failItemStorage.map.has(LEGACY_ARCHIVED_SESSIONS_KEY), true);
    assert.equal(failItemStorage.map.has(ARCHIVE_INDEX_KEY), false);

    // Failure during v2 index write
    const failIndexStorage = createInstrumentedStorage({
      failSetKeys: new Set([ARCHIVE_INDEX_KEY]),
    });
    failIndexStorage.map.set(LEGACY_ARCHIVED_SESSIONS_KEY, legacySessions);
    const res2 = await loadArchivedSessionIndex(failIndexStorage.adapter);
    assert.deepEqual(res2, []);
    assert.equal(failIndexStorage.map.has(LEGACY_ARCHIVED_SESSIONS_KEY), true);
  });

  it("evicts and deletes oldest per-session keys when exceeding the 50-session cap", async () => {
    const storage = createInstrumentedStorage();
    for (let i = 1; i <= 52; i++) {
      const snap = createSessionSnapshot({
        id: `cap-${i}`,
        title: `Session ${i}`,
        archivedAt: 1700000000000 + i * 1000,
        segments: [seg(`s-${i}`, `Transcript ${i}`)],
        turns: [],
        askMessages: [],
        completion: "",
      });
      assert.ok(snap);
      const res = await saveArchivedSession(snap, storage.adapter);
      assert.equal(res.ok, true);
    }

    const index = await loadArchivedSessionIndex(storage.adapter);
    assert.equal(index.length, 50);
    assert.equal(index[0].id, "cap-52");
    assert.equal(index[49].id, "cap-3");
    assert.equal(storage.map.has(archivedSessionItemKey("cap-1")), false);
    assert.equal(storage.map.has(archivedSessionItemKey("cap-2")), false);
    assert.equal(storage.map.has(archivedSessionItemKey("cap-3")), true);
    assert.ok(storage.deletes.includes(archivedSessionItemKey("cap-1")));
    assert.ok(storage.deletes.includes(archivedSessionItemKey("cap-2")));
  });

  it("never corrupts index or other sessions when a single session write fails", async () => {
    const failKeys = new Set<string>();
    const storage = createInstrumentedStorage({ failSetKeys: failKeys });

    const s1 = createSessionSnapshot({
      id: "safe-1",
      title: "Safe One",
      archivedAt: 1700000001000,
      segments: [seg("s1", "One")],
      turns: [],
      askMessages: [],
      completion: "",
    });
    const s2 = createSessionSnapshot({
      id: "safe-2",
      title: "Safe Two",
      archivedAt: 1700000002000,
      segments: [seg("s2", "Two")],
      turns: [],
      askMessages: [],
      completion: "",
    });
    const s3 = createSessionSnapshot({
      id: "safe-3",
      title: "Safe Three",
      archivedAt: 1700000003000,
      segments: [seg("s3", "Three")],
      turns: [],
      askMessages: [],
      completion: "",
    });
    assert.ok(s1 && s2 && s3);

    await saveArchivedSession(s1, storage.adapter);
    await saveArchivedSession(s2, storage.adapter);

    // Inject write failure on s3 item key
    failKeys.add(archivedSessionItemKey("safe-3"));
    const failedSave = await saveArchivedSession(s3, storage.adapter);
    assert.equal(failedSave.ok, false);
    const indexAfterFailedSave = await loadArchivedSessionIndex(
      storage.adapter,
    );
    assert.deepEqual(
      indexAfterFailedSave.map((m) => m.id),
      ["safe-2", "safe-1"],
    );

    // Inject write failure on s2 update
    failKeys.add(archivedSessionItemKey("safe-2"));
    const failedUpdate = await updateArchivedSession(
      "safe-2",
      { title: "Corrupted Title" },
      storage.adapter,
    );
    assert.equal(failedUpdate.ok, false);
    const indexAfterFailedUpdate = await loadArchivedSessionIndex(
      storage.adapter,
    );
    assert.equal(indexAfterFailedUpdate[0].title, "Safe Two");
    const intactS1 = await loadArchivedSession("safe-1", storage.adapter);
    assert.equal(intactS1?.title, "Safe One");
  });

  it("regression: updateArchivedSession debrief checkbox toggle reads/writes only target key with zero unrelated session I/O", async () => {
    const storage = createInstrumentedStorage();
    const initialDebrief = parseDebriefMarkdown(`
## Key Moments
- Discussed distributed queues.
## Follow-Up Items
- [ ] Review backpressure patterns.
- [ ] Benchmark consumer lag.
`);

    for (let i = 0; i < 10; i++) {
      const snap = createSessionSnapshot({
        id: `reg-${i}`,
        title: `Session ${i}`,
        archivedAt: 1700000000000 + i * 1000,
        segments: [seg(`s-${i}`, `Segment text for session ${i}`)],
        turns: [],
        askMessages: [],
        completion: "",
        debrief: i === 5 ? initialDebrief : null,
      });
      assert.ok(snap);
      await saveArchivedSession(snap, storage.adapter);
    }

    // 1. Checkbox toggle on existing debrief: title & hasDebrief unchanged -> 1 detail read, 1 detail write, 0 index writes, 0 unrelated reads
    storage.resetStats();
    const toggledDebrief = {
      ...initialDebrief,
      followUpItems: initialDebrief.followUpItems.map((item, idx) =>
        idx === 0 ? { ...item, checked: true } : item,
      ),
    };
    const toggleRes = await updateArchivedSession(
      "reg-5",
      { debrief: toggledDebrief },
      storage.adapter,
    );
    assert.equal(toggleRes.ok, true);
    assert.equal(toggleRes.indexUpdated, false);
    assert.deepEqual(storage.reads, [archivedSessionItemKey("reg-5")]);
    assert.deepEqual(storage.writes, [archivedSessionItemKey("reg-5")]);

    const verified = await loadArchivedSession("reg-5", storage.adapter);
    assert.equal(verified?.debrief?.followUpItems[0].checked, true);

    // 2. Generating a debrief on a session without one: hasDebrief changes false -> true -> updates index, still 0 unrelated session reads/writes
    storage.resetStats();
    const genRes = await updateArchivedSession(
      "reg-3",
      { debrief: initialDebrief },
      storage.adapter,
    );
    assert.equal(genRes.ok, true);
    assert.equal(genRes.indexUpdated, true);
    assert.deepEqual(storage.reads, [
      archivedSessionItemKey("reg-3"),
      ARCHIVE_INDEX_KEY,
    ]);
    assert.deepEqual(storage.writes, [
      archivedSessionItemKey("reg-3"),
      ARCHIVE_INDEX_KEY,
    ]);
    const idxEntry = genRes.sessions?.find((m) => m.id === "reg-3");
    assert.equal(idxEntry?.hasDebrief, true);
  });

  it("benchmark: 50 full sessions (2,000 segments + words + screenshots) shows dramatic reduction in mount hydration and debrief toggle I/O", async () => {
    const SESSION_COUNT = 50;
    const SEGMENTS_PER_SESSION = 2000;
    const FAKE_SCREENSHOT = `data:image/png;base64,${"A".repeat(4096)}`;

    const baseWords = [
      { word: "We", punctuated_word: "We", start: 0, end: 0.1, speaker: 0 },
      {
        word: "handle",
        punctuated_word: "handle",
        start: 0.1,
        end: 0.3,
        speaker: 0,
      },
      {
        word: "high",
        punctuated_word: "high",
        start: 0.3,
        end: 0.5,
        speaker: 0,
      },
      {
        word: "throughput",
        punctuated_word: "throughput",
        start: 0.5,
        end: 0.8,
        speaker: 0,
      },
      {
        word: "traffic.",
        punctuated_word: "traffic.",
        start: 0.8,
        end: 1.0,
        speaker: 0,
      },
    ];

    const debrief = parseDebriefMarkdown(`
## Key Moments
- Covered distributed caching.
## Follow-Up Items
- [ ] Review lease expiry handling.
- [ ] Benchmark Redis cluster failover.
`);

    const heavyLegacySessions: ArchivedSessionSnapshot[] = Array.from(
      { length: SESSION_COUNT },
      (_, sIdx) => ({
        id: `bench-${sIdx}`,
        title: `Benchmark Session ${sIdx}`,
        archivedAt: 1700000000000 + sIdx * 1000,
        reason: "new-session",
        segments: Array.from(
          { length: SEGMENTS_PER_SESSION },
          (__, segIdx) => ({
            id: `b${sIdx}-s${segIdx}`,
            text: `We handle high throughput traffic segment ${segIdx}.`,
            words: baseWords.map((w) => ({ ...w })),
            startTime: segIdx * 2,
            endTime: segIdx * 2 + 1.5,
            speaker: segIdx % 2,
            isFinal: true,
            timestamp: "2026-01-01T00:00:00.000Z",
          }),
        ),
        turns: [
          {
            id: `t-${sIdx}`,
            question: "How do you prevent cache stampedes?",
            answer:
              "Use request coalescing and probabilistic early expiration.",
            createdAt: 1700000000000 + sIdx,
            kind: "copilot",
          },
        ],
        askMessages: [
          {
            id: `m-${sIdx}`,
            role: "user",
            text: "Analyze this architecture diagram",
            images: [FAKE_SCREENSHOT],
            ts: 1700000000000 + sIdx,
          },
        ],
        completion: "Use request coalescing.",
        debrief,
      }),
    );

    // --- Baseline (legacy v1 single-blob read/rewrite pattern) ---
    const legacyStorage = createInstrumentedStorage();
    await legacyStorage.adapter.set(
      LEGACY_ARCHIVED_SESSIONS_KEY,
      heavyLegacySessions,
    );
    legacyStorage.resetStats();

    const baselineMountStart = performance.now();
    const legacyLoaded = await legacyStorage.adapter.get<
      ArchivedSessionSnapshot[]
    >(LEGACY_ARCHIVED_SESSIONS_KEY);
    const baselineMountMs = performance.now() - baselineMountStart;
    const baselineMountBytesRead = legacyStorage.bytesRead;
    assert.equal(legacyLoaded?.length, SESSION_COUNT);

    legacyStorage.resetStats();
    const baselineToggleStart = performance.now();
    const allForToggle =
      (await legacyStorage.adapter.get<ArchivedSessionSnapshot[]>(
        LEGACY_ARCHIVED_SESSIONS_KEY,
      )) ?? [];
    const patchedLegacy = allForToggle.map((item) =>
      item.id === "bench-25" && item.debrief
        ? {
            ...item,
            debrief: {
              ...item.debrief,
              followUpItems: item.debrief.followUpItems.map((f, idx) =>
                idx === 0 ? { ...f, checked: true } : f,
              ),
            },
          }
        : item,
    );
    await legacyStorage.adapter.set(
      LEGACY_ARCHIVED_SESSIONS_KEY,
      patchedLegacy,
    );
    const baselineToggleMs = performance.now() - baselineToggleStart;
    const baselineToggleBytesWritten = legacyStorage.bytesWritten;

    // --- Post-fix (v2 split index + per-session keys + words stripped) ---
    const v2Storage = createInstrumentedStorage();
    // Seed v1 and migrate once to v2 (same 50 sessions)
    v2Storage.map.set(LEGACY_ARCHIVED_SESSIONS_KEY, heavyLegacySessions);
    await loadArchivedSessionIndex(v2Storage.adapter);
    v2Storage.resetStats();

    // 1. App startup on Copilot tab: 0 archive reads
    const v2StartupBytesRead = v2Storage.bytesRead;
    assert.equal(v2StartupBytesRead, 0);

    // 2. Opening History tab: loads compact metadata index only
    const v2IndexStart = performance.now();
    const v2Index = await loadArchivedSessionIndex(v2Storage.adapter);
    const v2IndexMs = performance.now() - v2IndexStart;
    const v2IndexBytesRead = v2Storage.bytesRead;
    assert.equal(v2Index.length, SESSION_COUNT);

    // 3. Toggling debrief checkbox in SessionDetailPane: touches 1 session key only
    v2Storage.resetStats();
    const v2ToggleStart = performance.now();
    const toggledDebrief = {
      ...debrief,
      followUpItems: debrief.followUpItems.map((f, idx) =>
        idx === 0 ? { ...f, checked: true } : f,
      ),
    };
    const v2ToggleRes = await updateArchivedSession(
      "bench-25",
      { debrief: toggledDebrief },
      v2Storage.adapter,
    );
    const v2ToggleMs = performance.now() - v2ToggleStart;
    const v2ToggleBytesWritten = v2Storage.bytesWritten;
    assert.equal(v2ToggleRes.ok, true);
    assert.equal(v2ToggleRes.indexUpdated, false);

    // Assert post-fix improvements
    assert.ok(
      v2IndexBytesRead < baselineMountBytesRead * 0.01,
      `expected v2 index read (${v2IndexBytesRead}B) < 1% of baseline mount read (${baselineMountBytesRead}B)`,
    );
    assert.ok(
      v2ToggleBytesWritten < baselineToggleBytesWritten * 0.05,
      `expected v2 toggle write (${v2ToggleBytesWritten}B) < 5% of baseline toggle write (${baselineToggleBytesWritten}B)`,
    );

    console.info(
      `[Archive Benchmark 50x2000] ` +
        `Baseline mount: ${baselineMountMs.toFixed(1)}ms (${(baselineMountBytesRead / 1024 / 1024).toFixed(2)} MB read) | ` +
        `v2 Copilot mount: 0ms (0 B read) | ` +
        `v2 History index: ${v2IndexMs.toFixed(2)}ms (${(v2IndexBytesRead / 1024).toFixed(1)} KB read) | ` +
        `Baseline debrief toggle: ${baselineToggleMs.toFixed(1)}ms (${(baselineToggleBytesWritten / 1024 / 1024).toFixed(2)} MB written) | ` +
        `v2 debrief toggle: ${v2ToggleMs.toFixed(2)}ms (${(v2ToggleBytesWritten / 1024).toFixed(1)} KB written)`,
    );
  });
});
