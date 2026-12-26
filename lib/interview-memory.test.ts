import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encode } from "gpt-tokenizer";
import { buildMaskedByokStatus, mergeByokPartial } from "./byok-shared";
import {
  buildAskLiveContext,
  buildSmartCopilotMessages,
  buildTranscriptContextWindow,
  countFinalizedPrefix,
  detectInterviewQuestion,
  extractAutoAnswerQuestion,
  extractFocusQuestion,
  formatDiarizedTranscript,
  isContextLengthError,
  isSameInterviewQuestion,
  type CopilotTurn,
} from "./interview-memory";
import {
  buildAskThreadOpenAiMessages,
  DEFAULT_ASK_SYSTEM_PROMPT,
  DEFAULT_COPILOT_PROMPT,
  DEFAULT_PROMPTS,
  DEFAULT_SUMMARIZER_PROMPT,
} from "./openai-stream";
import { buildContextBlock, truncateContextForBudget } from "./prompt-context";
import {
  DEFAULT_RESPONSE_PREFERENCES,
  formatResponseStyleDirectives,
  normalizeResponsePreferences,
} from "./prompt-storage";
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
    audioChannel: opts.audioChannel,
    speakerRole: opts.speakerRole,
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
    assert.ok(DEFAULT_SUMMARIZER_PROMPT.includes("meeting and interview note-taker"));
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
    const interviewerSeg = seg("sys-1", "How would you design a rate limiter?", {
      audioChannel: "system",
      speakerRole: "interviewer",
    });
    const candidateSeg = seg("mic-1", "Should I optimize for latency or consistency?", {
      audioChannel: "mic",
      speakerRole: "candidate",
    });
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
      seg("2", "How would you handle cross-region failover without data loss?", {
        audioChannel: "system",
        speakerRole: "interviewer",
      }),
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
    assert.ok(md.includes("- `00:14` **Interviewer**: Thanks for joining today."));
    assert.ok(md.includes("- `00:22` **Me**: Happy to be here."));
    assert.ok(
      md.includes("- `00:45` **Interviewer**: How would you design a rate limiter?"),
    );
  });
});
