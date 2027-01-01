import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildByokQueryString } from "./deepgramLiveConnection";
import {
  appendDeepgramVocabularyParams,
  extractProfileVocabulary,
  formatOpenAiSttPrompt,
  getDeepgramVocabularyParamName,
  MAX_DEEPGRAM_QUERY_LENGTH,
  MAX_OPENAI_STT_PROMPT_LENGTH,
  MAX_STT_TERM_LENGTH,
  MAX_STT_VOCABULARY_TERMS,
  normalizeVocabularyTerms,
  resolveSttVocabulary,
  sanitizeVocabularyTerm,
} from "./sttVocabulary";

// Mirrors ALLOWED_DEEPGRAM_QUERY_PARAMS in electron/ipc/byok-ws.ts
const ALLOWED_DEEPGRAM_QUERY_PARAMS = new Set([
  "model",
  "interim_results",
  "smart_format",
  "diarize",
  "language",
  "endpointing",
  "vad_events",
  "utterance_end_ms",
  "encoding",
  "sample_rate",
  "channels",
  "punctuate",
  "numerals",
  "profanity_filter",
  "redact",
  "keywords",
  "keyterm",
  "multichannel",
  "tier",
  "version",
  "detect_language",
  "no_delay",
  "mip_opt_out",
  "tag",
]);

describe("sttVocabulary extraction and sanitization", () => {
  it("deterministically extracts company, camelCase identifiers, acronyms, and domain terms", () => {
    const profile = {
      company: "Stripe",
      interviewNotes:
        "Focus on Idempotency keys, gRPC services, and PostgreSQL partitioning.",
      jobDescription:
        "Build distributed payment ledgers with Kafka, Kubernetes, RBAC, and OpenTelemetry.",
      resumeText:
        "Led migration from MongoDB to DynamoDB using TypeScript, Next.js, GraphQL, and CI/CD.",
    };

    const first = extractProfileVocabulary(profile);
    const second = extractProfileVocabulary(profile);
    assert.deepEqual(first, second);
    assert.equal(first[0], "Stripe");

    const lowerSet = new Set(first.map((t) => t.toLowerCase()));
    for (const expected of [
      "stripe",
      "idempotency",
      "grpc",
      "postgresql",
      "kafka",
      "kubernetes",
      "rbac",
      "opentelemetry",
      "typescript",
      "next.js",
      "graphql",
      "ci/cd",
    ]) {
      assert.ok(
        lowerSet.has(expected),
        `Expected extracted vocabulary to include "${expected}", got: ${first.join(", ")}`,
      );
    }
  });

  it("strips PII (emails, phones, SSNs, URLs) and API keys/secrets", () => {
    const profile = {
      company: "AcmePay",
      interviewNotes:
        "Contact jane.doe@example.com or +1 (415) 555-0199 or 415-555-0123. SSN 123-45-6789.",
      jobDescription:
        "See https://internal.acmepay.io/docs and Bearer sk-proj-abc1234567890XYZ9876543210.",
      resumeText:
        "Token ghp_abcdefghijklmnopqrstuvwxyz123456 and AIzaSyD1234567890abcdefghijkLMNOPQ. Built Redis and gRPC.",
    };

    const terms = extractProfileVocabulary(profile);
    const joined = terms.join(" | ");
    assert.ok(!joined.includes("@"), `Leaked email: ${joined}`);
    assert.ok(!joined.includes("555"), `Leaked phone: ${joined}`);
    assert.ok(!joined.includes("123-45-6789"), `Leaked SSN: ${joined}`);
    assert.ok(!joined.includes("https://"), `Leaked URL: ${joined}`);
    assert.ok(!joined.includes("sk-proj-"), `Leaked OpenAI key: ${joined}`);
    assert.ok(!joined.includes("ghp_"), `Leaked GitHub token: ${joined}`);
    assert.ok(!joined.includes("AIza"), `Leaked Google API key: ${joined}`);
    assert.ok(terms.includes("AcmePay"));
    assert.ok(terms.includes("Redis"));
    assert.ok(terms.includes("gRPC"));
  });

  it("strips control characters, stop words, and deduplicates case-insensitively", () => {
    assert.equal(sanitizeVocabularyTerm("  the  "), null);
    assert.equal(sanitizeVocabularyTerm("experience"), null);
    assert.equal(sanitizeVocabularyTerm("123456"), null);
    assert.equal(sanitizeVocabularyTerm("user@company.com"), null);
    assert.equal(sanitizeVocabularyTerm("gRPC\x00\n\t"), "gRPC");
    assert.equal(sanitizeVocabularyTerm("C++"), "C++");
    assert.equal(sanitizeVocabularyTerm(".NET"), ".NET");

    const normalized = normalizeVocabularyTerms([
      "Snowflake",
      "snowflake",
      "SNOWFLAKE",
      "GraphQL\u0007",
      "the",
      "OAuth2",
    ]);
    assert.deepEqual(normalized, ["Snowflake", "GraphQL", "OAuth2"]);
  });

  it("prioritizes manual terms first, then company, then extracted terms, and enforces 50-term & 48-char caps", () => {
    const longTerm = `SuperLongTechnicalIdentifier${"X".repeat(40)}`;
    const manyManual = Array.from({ length: 30 }, (_, i) => `ManualTerm${i}`);
    const manyNotes = Array.from(
      { length: 40 },
      (_, i) => `CamelTech${i}Api`,
    ).join(", ");

    const resolved = resolveSttVocabulary({
      customVocabulary: ["Snowflake", longTerm, ...manyManual],
      autoExtractVocabulary: true,
      profile: {
        company: "Stripe",
        interviewNotes: `Using Snowflake and ${manyNotes}`,
      },
    });

    assert.equal(resolved.length, MAX_STT_VOCABULARY_TERMS);
    assert.equal(resolved[0], "Snowflake");
    assert.equal(resolved[1].length, MAX_STT_TERM_LENGTH);
    // Company appears right after manual terms (32 manual terms -> index 32)
    assert.equal(resolved[32], "Stripe");
    // No case-insensitive duplicates
    const lowerSet = new Set(resolved.map((t) => t.toLowerCase()));
    assert.equal(lowerSet.size, resolved.length);
  });

  it("respects autoExtractVocabulary = false and returns only manual terms", () => {
    const resolved = resolveSttVocabulary({
      customVocabulary: ["Snowflake", "OAuth2"],
      autoExtractVocabulary: false,
      profile: {
        company: "Stripe",
        interviewNotes: "Idempotency, gRPC, PostgreSQL",
      },
    });
    assert.deepEqual(resolved, ["Snowflake", "OAuth2"]);
  });

  it("returns empty list cleanly when no terms or profile exist", () => {
    assert.deepEqual(resolveSttVocabulary({}), []);
    assert.equal(formatOpenAiSttPrompt([]), undefined);
  });
});

describe("OpenAI STT prompt formatting", () => {
  it("formats concise prompt and enforces 500-character bound without mid-term truncation", () => {
    const terms = Array.from(
      { length: 50 },
      (_, i) => `DistributedService${i}`,
    );
    const prompt = formatOpenAiSttPrompt(terms);
    assert.ok(prompt);
    assert.ok(prompt.length <= MAX_OPENAI_STT_PROMPT_LENGTH);
    assert.ok(prompt.startsWith("Key terms: "));
    // Every listed term must be a complete term from the input list
    const listed = prompt
      .slice("Key terms: ".length)
      .split(", ")
      .filter(Boolean);
    for (const item of listed) {
      assert.ok(terms.includes(item), `Unexpected truncated term: "${item}"`);
    }
  });
});

describe("Deepgram vocabulary query parameters", () => {
  it("uses keyterm for Nova-3 and keywords for Nova-2 across system and mic pipelines", () => {
    assert.equal(getDeepgramVocabularyParamName("nova-3"), "keyterm");
    assert.equal(getDeepgramVocabularyParamName("nova-3-medical"), "keyterm");
    assert.equal(getDeepgramVocabularyParamName("nova-2"), "keywords");
    assert.equal(getDeepgramVocabularyParamName("nova-2-general"), "keywords");

    const nova3SystemQs = buildByokQueryString({
      baseUrl: "https://api.deepgram.com",
      token: "dg-test",
      model: "nova-3",
      pipeline: "system",
      vocabularyTerms: ["Stripe", "gRPC", "PostgreSQL"],
    });
    const nova3SystemParams = new URLSearchParams(nova3SystemQs);
    assert.deepEqual(nova3SystemParams.getAll("keyterm"), [
      "Stripe",
      "gRPC",
      "PostgreSQL",
    ]);
    assert.deepEqual(nova3SystemParams.getAll("keywords"), []);
    for (const key of nova3SystemParams.keys()) {
      assert.ok(
        ALLOWED_DEEPGRAM_QUERY_PARAMS.has(key),
        `Param "${key}" not allowlisted`,
      );
    }

    const nova2MicQs = buildByokQueryString({
      baseUrl: "https://api.deepgram.com",
      token: "dg-test",
      model: "nova-2",
      pipeline: "mic",
      vocabularyTerms: ["Snowflake", "GraphQL"],
    });
    const nova2MicParams = new URLSearchParams(nova2MicQs);
    assert.deepEqual(nova2MicParams.getAll("keywords"), [
      "Snowflake",
      "GraphQL",
    ]);
    assert.deepEqual(nova2MicParams.getAll("keyterm"), []);
    for (const key of nova2MicParams.keys()) {
      assert.ok(
        ALLOWED_DEEPGRAM_QUERY_PARAMS.has(key),
        `Param "${key}" not allowlisted`,
      );
    }
  });

  it("bounds total Deepgram query string length safely", () => {
    const params = new URLSearchParams({
      model: "nova-3",
      diarize: "true",
      language: "multi",
      smart_format: "true",
      interim_results: "true",
    });
    const longTerms = Array.from(
      { length: 50 },
      (_, i) => `CustomTechnicalVocabularyTermNumber${i}ExtraLong`,
    );
    appendDeepgramVocabularyParams(params, "nova-3", longTerms);
    const serialized = params.toString();
    assert.ok(
      serialized.length <= MAX_DEEPGRAM_QUERY_LENGTH,
      `Query string exceeded limit: ${serialized.length} > ${MAX_DEEPGRAM_QUERY_LENGTH}`,
    );
    assert.ok(params.getAll("keyterm").length > 0);
  });

  it("omits vocabulary params when vocabularyTerms is empty or undefined", () => {
    const qs = buildByokQueryString({
      baseUrl: "https://api.deepgram.com",
      token: "dg-test",
      model: "nova-3",
      pipeline: "system",
      vocabularyTerms: [],
    });
    const params = new URLSearchParams(qs);
    assert.deepEqual(params.getAll("keyterm"), []);
    assert.deepEqual(params.getAll("keywords"), []);
  });
});
