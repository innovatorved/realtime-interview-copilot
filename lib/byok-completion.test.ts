import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type ByokCompletionDeps,
  type ByokCompletionOptions,
  MISSING_BYOK_CONFIG_ERROR,
  runByokCompletion,
} from "@/lib/byok-completion";
import type { ByokRuntime } from "@/lib/byok-local";
import type { ChatMessage } from "@/lib/openai-stream";
import type { UsageTelemetryPayload } from "@/lib/session-tracking";
import type { StreamFlusher } from "@/lib/stream-flush";

function makeBaseOptions(
  overrides: Partial<ByokCompletionOptions> = {},
): ByokCompletionOptions {
  return {
    buildMessages: (compact) => [
      { role: "user", content: compact ? "compact-prompt" : "full-prompt" },
    ],
    onUpdate: () => {},
    aiSessionId: "session-1",
    aiTraceId: "trace-1",
    aiSpanName: "ask_ai_completion",
    flag: "ASK_AI",
    promptChars: 11,
    hasImage: false,
    imageCount: 0,
    surface: "web",
    ...overrides,
  };
}

function makeReadyByok(
  overrides: Partial<NonNullable<ByokRuntime["openai"]>> = {},
): ByokRuntime {
  return {
    openai: {
      token: "sk-test-12345678901234567890",
      baseUrl: "https://api.openai.com/v1",
      modelName: "gpt-4.1-mini",
      maxTokens: 1024,
      reasoningEffort: "medium",
      ...overrides,
    },
  };
}

function createSpyFlusher() {
  let scheduled = 0;
  let flushed = 0;
  let disposed = 0;
  let applyFn: (() => void) | null = null;
  let dirty = false;

  const factory: ByokCompletionDeps["createStreamFlusher"] = (
    apply,
  ): StreamFlusher => {
    applyFn = apply;
    return {
      schedule() {
        scheduled++;
        dirty = true;
      },
      flush() {
        flushed++;
        if (dirty && applyFn) {
          dirty = false;
          applyFn();
        }
      },
      dispose() {
        disposed++;
        dirty = false;
      },
    };
  };

  return {
    factory,
    get counts() {
      return { scheduled, flushed, disposed };
    },
  };
}

describe("runByokCompletion", () => {
  it("throws Settings error on missing or incomplete BYOK config without emitting usage telemetry", async () => {
    const configs: ByokRuntime[] = [
      {},
      {
        openai: {
          token: "",
          baseUrl: "https://api.openai.com/v1",
          modelName: "gpt-4.1",
        },
      },
      { openai: { token: "sk-abc", baseUrl: "", modelName: "gpt-4.1" } },
      {
        openai: {
          token: "sk-abc",
          baseUrl: "https://api.openai.com/v1",
          modelName: "",
        },
      },
    ];

    for (const cfg of configs) {
      let streamCalls = 0;
      const telemetryCalls: UsageTelemetryPayload[] = [];
      const exceptionCalls: unknown[] = [];

      await assert.rejects(
        () =>
          runByokCompletion(makeBaseOptions(), {
            getByok: async () => cfg,
            streamChatCompletion: async () => {
              streamCalls++;
            },
            reportUsageTelemetry: (p) => telemetryCalls.push(p),
            trackAnalyticsException: (e) => exceptionCalls.push(e),
          }),
        { message: MISSING_BYOK_CONFIG_ERROR },
      );

      assert.equal(streamCalls, 0);
      assert.equal(telemetryCalls.length, 0);
      assert.equal(exceptionCalls.length, 1);
      assert.ok(exceptionCalls[0] instanceof Error);
      assert.equal(
        (exceptionCalls[0] as Error).message,
        MISSING_BYOK_CONFIG_ERROR,
      );
    }
  });

  it("classifies openai vs openai_compatible, streams flushed output, and emits ok telemetry", async () => {
    const flusherSpy = createSpyFlusher();
    const updates: string[] = [];
    const telemetryCalls: UsageTelemetryPayload[] = [];
    const streamArgsList: Parameters<
      ByokCompletionDeps["streamChatCompletion"]
    >[0][] = [];
    let tick = 100;

    const result = await runByokCompletion(
      makeBaseOptions({
        onUpdate: (acc) => updates.push(acc),
        flag: "ASK_AI",
        promptChars: 42,
        hasImage: true,
        imageCount: 2,
        surface: "electron",
      }),
      {
        getByok: async () => makeReadyByok(),
        createStreamFlusher: flusherSpy.factory,
        streamChatCompletion: async (args) => {
          streamArgsList.push(args);
          args.onDelta("Hello");
          args.onDelta("");
          args.onDelta(" world");
        },
        reportUsageTelemetry: (p) => telemetryCalls.push(p),
        trackAnalyticsException: () => {
          throw new Error("should not report exception on success");
        },
        now: () => {
          const val = tick;
          tick += 250;
          return val;
        },
      },
    );

    assert.equal(result, "Hello world");
    assert.deepEqual(updates, ["Hello world"]);
    assert.deepEqual(flusherSpy.counts, {
      scheduled: 2,
      flushed: 1,
      disposed: 1,
    });
    assert.equal(streamArgsList.length, 1);
    assert.equal(streamArgsList[0].model, "gpt-4.1-mini");
    assert.equal(streamArgsList[0].maxTokens, 1024);
    assert.equal(streamArgsList[0].reasoningEffort, "medium");
    assert.equal(streamArgsList[0].aiSpanName, "ask_ai_completion");
    assert.deepEqual(telemetryCalls, [
      {
        action: "completion",
        flag: "ASK_AI",
        provider: "openai",
        model: "gpt-4.1-mini",
        host: "api.openai.com",
        promptChars: 42,
        responseChars: 11,
        durationMs: 250,
        status: "ok",
        errorCode: null,
        hasImage: true,
        imageCount: 2,
        surface: "electron",
      },
    ]);

    // Verify non-OpenAI baseUrl classifies as openai_compatible
    const compatTelemetry: UsageTelemetryPayload[] = [];
    await runByokCompletion(
      makeBaseOptions({ flag: "COPILOT", surface: "full" }),
      {
        getByok: async () =>
          makeReadyByok({
            baseUrl: "https://openrouter.ai/api/v1",
            modelName: "anthropic/claude-sonnet-4",
          }),
        streamChatCompletion: async (args) => {
          args.onDelta("ok");
        },
        reportUsageTelemetry: (p) => compatTelemetry.push(p),
        now: () => 500,
      },
    );

    assert.equal(compatTelemetry.length, 1);
    assert.equal(compatTelemetry[0].provider, "openai_compatible");
    assert.equal(compatTelemetry[0].host, "openrouter.ai");
    assert.equal(compatTelemetry[0].flag, "COPILOT");
  });

  it("retries once with compact context when empty output hits a context-length error", async () => {
    const flusherSpy = createSpyFlusher();
    const compactFlags: boolean[] = [];
    const seenMessages: ChatMessage[][] = [];
    const telemetryCalls: UsageTelemetryPayload[] = [];
    const exceptionCalls: unknown[] = [];

    const result = await runByokCompletion(
      makeBaseOptions({
        buildMessages: (compact) => {
          compactFlags.push(compact);
          return [{ role: "user", content: compact ? "compact" : "full" }];
        },
        flag: "SUMMARIZER",
        aiSpanName: "interview_summary_completion",
      }),
      {
        getByok: async () => makeReadyByok(),
        createStreamFlusher: flusherSpy.factory,
        streamChatCompletion: async (args) => {
          seenMessages.push(args.messages);
          if (seenMessages.length === 1) {
            throw new Error(
              "HTTP 400: This model's maximum context length is 8192 tokens.",
            );
          }
          args.onDelta("Compact summary");
        },
        reportUsageTelemetry: (p) => telemetryCalls.push(p),
        trackAnalyticsException: (e) => exceptionCalls.push(e),
      },
    );

    assert.equal(result, "Compact summary");
    assert.deepEqual(compactFlags, [false, true]);
    assert.equal(seenMessages.length, 2);
    assert.equal(seenMessages[0][0].content, "full");
    assert.equal(seenMessages[1][0].content, "compact");
    assert.equal(exceptionCalls.length, 0);
    assert.equal(telemetryCalls.length, 1);
    assert.equal(telemetryCalls[0].status, "ok");
    assert.equal(telemetryCalls[0].responseChars, "Compact summary".length);
    assert.equal(flusherSpy.counts.flushed, 1);
    assert.equal(flusherSpy.counts.disposed, 1);
  });

  it("does not retry when partial output was already streamed before a context-length error", async () => {
    const flusherSpy = createSpyFlusher();
    const compactFlags: boolean[] = [];
    const updates: string[] = [];
    const telemetryCalls: UsageTelemetryPayload[] = [];
    const exceptionCalls: unknown[] = [];

    await assert.rejects(
      () =>
        runByokCompletion(
          makeBaseOptions({
            buildMessages: (compact) => {
              compactFlags.push(compact);
              return [{ role: "user", content: "full" }];
            },
            onUpdate: (acc) => updates.push(acc),
          }),
          {
            getByok: async () => makeReadyByok(),
            createStreamFlusher: flusherSpy.factory,
            streamChatCompletion: async (args) => {
              args.onDelta("Partial");
              throw new Error(
                "HTTP 400: maximum context length exceeded mid-stream",
              );
            },
            reportUsageTelemetry: (p) => telemetryCalls.push(p),
            trackAnalyticsException: (e) => exceptionCalls.push(e),
          },
        ),
      /maximum context length/,
    );

    assert.deepEqual(compactFlags, [false]);
    assert.deepEqual(updates, ["Partial"]);
    assert.equal(flusherSpy.counts.flushed, 1);
    assert.equal(flusherSpy.counts.disposed, 1);
    assert.equal(exceptionCalls.length, 1);
    assert.equal(telemetryCalls.length, 1);
    assert.equal(telemetryCalls[0].status, "error");
    assert.equal(telemetryCalls[0].errorCode, "bad_request");
    assert.equal(telemetryCalls[0].responseChars, "Partial".length);
  });

  it("reports rate_limited status on HTTP 429 without retrying", async () => {
    const telemetryCalls: UsageTelemetryPayload[] = [];
    let attempts = 0;

    await assert.rejects(
      () =>
        runByokCompletion(makeBaseOptions(), {
          getByok: async () => makeReadyByok(),
          streamChatCompletion: async () => {
            attempts++;
            throw new Error("Provider error (HTTP 429): Rate limit exceeded");
          },
          reportUsageTelemetry: (p) => telemetryCalls.push(p),
          trackAnalyticsException: () => {},
        }),
      /HTTP 429/,
    );

    assert.equal(attempts, 1);
    assert.equal(telemetryCalls.length, 1);
    assert.equal(telemetryCalls[0].status, "rate_limited");
    assert.equal(telemetryCalls[0].errorCode, "rate_limited");
  });

  it("suppresses telemetry and exception reporting on AbortError while flushing and rethrowing", async () => {
    const flusherSpy = createSpyFlusher();
    const updates: string[] = [];
    const telemetryCalls: UsageTelemetryPayload[] = [];
    const exceptionCalls: unknown[] = [];

    const abortErr = new DOMException("Aborted", "AbortError");

    await assert.rejects(
      () =>
        runByokCompletion(
          makeBaseOptions({
            onUpdate: (acc) => updates.push(acc),
          }),
          {
            getByok: async () => makeReadyByok(),
            createStreamFlusher: flusherSpy.factory,
            streamChatCompletion: async (args) => {
              args.onDelta("Chunk before abort");
              throw abortErr;
            },
            reportUsageTelemetry: (p) => telemetryCalls.push(p),
            trackAnalyticsException: (e) => exceptionCalls.push(e),
          },
        ),
      (err: unknown) => err === abortErr,
    );

    assert.deepEqual(updates, ["Chunk before abort"]);
    assert.equal(flusherSpy.counts.flushed, 1);
    assert.equal(flusherSpy.counts.disposed, 1);
    assert.equal(telemetryCalls.length, 0);
    assert.equal(exceptionCalls.length, 0);
  });

  it("scrubs secrets before reporting analytics exceptions and guards against analytics failures", async () => {
    const telemetryCalls: UsageTelemetryPayload[] = [];
    const exceptionCalls: unknown[] = [];
    const rawSecret = "sk-proj-supersecretkey1234567890";

    await assert.rejects(
      () =>
        runByokCompletion(makeBaseOptions(), {
          getByok: async () => makeReadyByok(),
          streamChatCompletion: async () => {
            throw new Error(
              `Request failed (HTTP 500) with Bearer ${rawSecret}`,
            );
          },
          reportUsageTelemetry: (p) => telemetryCalls.push(p),
          trackAnalyticsException: (e) => {
            exceptionCalls.push(e);
            throw new Error("PostHog offline");
          },
        }),
      /HTTP 500/,
    );

    assert.equal(exceptionCalls.length, 1);
    assert.ok(exceptionCalls[0] instanceof Error);
    const reportedMsg = (exceptionCalls[0] as Error).message;
    assert.ok(!reportedMsg.includes(rawSecret));
    assert.ok(reportedMsg.includes("HTTP 500"));

    // Usage telemetry still runs even when trackAnalyticsException throws
    assert.equal(telemetryCalls.length, 1);
    assert.equal(telemetryCalls[0].status, "error");
    assert.equal(telemetryCalls[0].errorCode, "http_5xx");
  });
});
