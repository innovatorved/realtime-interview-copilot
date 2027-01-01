import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deserializeSessionSnapshot,
  parseDebriefMarkdown,
  serializeSessionSnapshot,
} from "@/lib/interview-memory";
import {
  buildMockFollowUpMessages,
  buildMockHintPreviewMessages,
  buildMockInterviewerQuestionMessages,
  buildMockSessionTranscriptSegments,
  buildMockSessionTurns,
  clampMockQuestionCount,
  createMockArchiveSnapshot,
  deriveMockTopicLabel,
  extractMockTopicTags,
  formatMockElapsed,
  type MockTurn,
  resolveDefaultRoundType,
} from "@/lib/mock-interview";

function makeSampleTurn(overrides: Partial<MockTurn> = {}): MockTurn {
  return {
    id: "turn-1",
    index: 1,
    question:
      "Walk me through how you design idempotency keys for high-throughput payment mutations.",
    topicLabel: "Idempotency keys for high-through…",
    tags: ["IDEMPOTENCY", "RELIABILITY", "SCALABILITY"],
    answer:
      "I would use a two-tier idempotency store with Redis SETNX for hot deduplication and PostgreSQL unique constraints for durable ledger guarantees.",
    followUpQuestion:
      "What happens if Redis fails over mid-request before the Postgres transaction commits?",
    followUpAnswer:
      "We fall back to the Postgres unique index and return the stored response once committed.",
    stage: "completed",
    startedAt: 1_700_000_000_000,
    completedAt: 1_700_000_060_000,
    ...overrides,
  };
}

describe("lib/mock-interview", () => {
  it("resolves default round types from profile stage and clamps question counts to 3..8", () => {
    assert.equal(resolveDefaultRoundType("behavioral"), "Behavioral");
    assert.equal(resolveDefaultRoundType("System Design"), "System Design");
    assert.equal(resolveDefaultRoundType("unknown stage"), "System Design");
    assert.equal(resolveDefaultRoundType(null), "System Design");

    assert.equal(clampMockQuestionCount(1), 3);
    assert.equal(clampMockQuestionCount(5), 5);
    assert.equal(clampMockQuestionCount(12), 8);
    assert.equal(clampMockQuestionCount(Number.NaN), 5);
  });

  it("grounds interviewer question prompts in active resume, JD, and prior turns", () => {
    const messages = buildMockInterviewerQuestionMessages({
      roundType: "System Design",
      questionIndex: 2,
      totalQuestions: 5,
      personaPrompt:
        "Resume: Led distributed ingestion pipeline handling 45k req/s.\nJD: Stripe Staff Backend Engineer.",
      company: "Stripe",
      profileName: "Senior Backend",
      previousTurns: [makeSampleTurn()],
    });

    assert.equal(messages[0]?.role, "system");
    const sysText = String(messages[0]?.content ?? "");
    assert.ok(sysText.includes("System Design"));
    assert.ok(sysText.includes("Question 2 of 5"));
    assert.ok(sysText.includes("45k req/s"));
    assert.ok(sysText.includes("Stripe"));

    // Prior question, answer, follow-up, and follow-up answer are included in conversation history.
    assert.ok(
      messages.some(
        (m) =>
          m.role === "assistant" &&
          String(m.content).includes("idempotency keys"),
      ),
    );
    assert.ok(
      messages.some(
        (m) => m.role === "user" && String(m.content).includes("Redis SETNX"),
      ),
    );
  });

  it("builds adaptive follow-up prompts grounded in the candidate answer", () => {
    const messages = buildMockFollowUpMessages({
      roundType: "Behavioral",
      personaPrompt: "Resume: Managed 6-person platform team.",
      company: "Acme",
      question: "Tell me about a time you resolved a cross-team conflict.",
      candidateAnswer:
        "I aligned product and infra around a shared SLO dashboard.",
    });

    assert.equal(messages[0]?.role, "system");
    assert.ok(String(messages[0]?.content).includes("adaptive follow-up"));
    assert.ok(
      messages.some(
        (m) =>
          m.role === "user" &&
          String(m.content).includes("shared SLO dashboard"),
      ),
    );
  });

  it("builds Copilot Hint Preview messages with active custom prompt and response preferences", () => {
    const messages = buildMockHintPreviewMessages({
      question: "How would you design a rate limiter for webhooks?",
      personaPrompt: "Resume: Built 45k req/s event pipeline with Redis.",
      previousTurns: [makeSampleTurn()],
      customCopilotPrompt: "Always lead with concrete metrics first.",
      responsePreferences: {
        answerLength: "concise",
        tone: "executive",
        answerLanguage: "English",
        codingLanguage: "TypeScript",
      },
    });

    const sysText = String(messages[0]?.content ?? "");
    assert.ok(sysText.includes("Always lead with concrete metrics first."));
    assert.ok(sysText.includes("Concise"));
    assert.ok(sysText.includes("Executive"));
    assert.ok(sysText.includes("45k req/s event pipeline"));
    const lastMsg = messages[messages.length - 1];
    assert.equal(lastMsg?.role, "user");
    assert.ok(String(lastMsg?.content).includes("rate limiter for webhooks"));
  });

  it("archives completed mock sessions with Practice metadata and round-trips through serialization", () => {
    const debriefMd = [
      "## Key Moments",
      "- Proposed two-tier Redis + Postgres idempotency store",
      "## Strengths",
      "- Clear failure-mode reasoning on Redis failover",
      "## Gaps",
      "- Could quantify p99 latency budget earlier",
      "## Follow-Up Items",
      "- [ ] Practice backpressure and multi-region failover math",
    ].join("\n");
    const debrief = parseDebriefMarkdown(debriefMd, 1_700_000_120_000);

    const snapshot = createMockArchiveSnapshot({
      roundType: "System Design",
      questionCount: 5,
      company: "Stripe",
      profileName: "Staff SWE",
      turns: [makeSampleTurn()],
      debrief,
      debriefMarkdown: debriefMd,
      archivedAt: 1_700_000_120_000,
    });

    assert.ok(snapshot);
    assert.equal(snapshot.sessionKind, "practice");
    assert.equal(snapshot.reason, "mock-complete");
    assert.equal(snapshot.title, "Stripe · System Design Mock");
    assert.deepEqual(snapshot.practiceMeta, {
      roundType: "System Design",
      questionCount: 5,
      completedQuestions: 1,
    });
    assert.equal(snapshot.segments.length, 4);
    assert.equal(snapshot.turns.length, 1);
    assert.equal(snapshot.debrief?.strengths.length, 1);

    const restored = deserializeSessionSnapshot(
      serializeSessionSnapshot(snapshot),
    );
    assert.ok(restored);
    assert.equal(restored.sessionKind, "practice");
    assert.equal(restored.reason, "mock-complete");
    assert.deepEqual(restored.practiceMeta, snapshot.practiceMeta);
  });

  it("derives concise topic labels, tags, transcript segments, and elapsed clock strings", () => {
    const tags = extractMockTopicTags(
      "Design a distributed token bucket rate limiter with backpressure.",
      "System Design",
    );
    assert.equal(tags.length, 3);
    assert.ok(tags.includes("RATE LIMITING"));
    assert.ok(tags.includes("BACKPRESSURE"));

    const label = deriveMockTopicLabel(
      "How would you design a webhook rate limiter?",
      "System Design",
      2,
    );
    assert.ok(label.length > 0 && label.length <= 34);

    assert.equal(formatMockElapsed(102_000), "01:42");
    assert.equal(buildMockSessionTranscriptSegments([]).length, 0);
    assert.equal(buildMockSessionTurns([]).length, 0);
  });
});
