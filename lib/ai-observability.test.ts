import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import posthog from "posthog-js";
import { buildPostHogInitOptions } from "@/instrumentation-client";
import {
  AI_OBSERVABILITY_PRIVACY_MODE,
  captureAiGeneration,
  isAiObservabilityPrivacyMode,
} from "@/lib/ai-observability";

describe("ai-observability privacy mode", () => {
  const originalWindow = globalThis.window;
  const originalCaptureFlag =
    process.env.NEXT_PUBLIC_POSTHOG_AI_CAPTURE_CONTENT;
  const originalCapture = posthog.capture;
  let capturedEvents: Array<{
    eventName: string;
    properties?: Record<string, unknown>;
  }> = [];

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_POSTHOG_AI_CAPTURE_CONTENT;
    capturedEvents = [];
    if (typeof globalThis.window === "undefined") {
      // Ensure captureAiGeneration runs its browser branch in unit tests.
      (globalThis as unknown as { window: object }).window = {};
    }
    posthog.capture = ((
      eventName: string,
      properties?: Record<string, unknown>,
    ) => {
      capturedEvents.push({ eventName, properties });
      return undefined;
    }) as typeof posthog.capture;
  });

  afterEach(() => {
    posthog.capture = originalCapture;
    if (originalCaptureFlag === undefined) {
      delete process.env.NEXT_PUBLIC_POSTHOG_AI_CAPTURE_CONTENT;
    } else {
      process.env.NEXT_PUBLIC_POSTHOG_AI_CAPTURE_CONTENT = originalCaptureFlag;
    }
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: object }).window;
    } else {
      (globalThis as unknown as { window: typeof window }).window =
        originalWindow;
    }
  });

  it("enables privacy mode by default and only disables it on explicit 'true' opt-in", () => {
    assert.equal(AI_OBSERVABILITY_PRIVACY_MODE, true);
    assert.equal(isAiObservabilityPrivacyMode(undefined), true);
    assert.equal(isAiObservabilityPrivacyMode(""), true);
    assert.equal(isAiObservabilityPrivacyMode("false"), true);
    assert.equal(isAiObservabilityPrivacyMode("1"), true);
    assert.equal(isAiObservabilityPrivacyMode("true"), false);
  });

  it("omits $ai_input and $ai_output_choices while preserving non-content metrics by default", () => {
    captureAiGeneration({
      sessionId: "copilot-session-1",
      traceId: "copilot-trace-1",
      spanName: "copilot_answer",
      model: "gpt-4o-mini",
      baseUrl: "https://user:secret@api.openai.com/v1?api_key=sk-123#frag",
      messages: [
        { role: "system", content: "Secret custom system prompt" },
        {
          role: "user",
          content: [
            { type: "text", text: "Confidential interview question" },
            {
              type: "image_url",
              image_url: { url: "data:image/png;base64,AAAA" },
            },
          ],
        },
      ],
      output: "Confidential generated answer",
      latencySeconds: 1.42,
      timeToFirstTokenSeconds: 0.31,
      maxTokens: 512,
    });

    assert.equal(capturedEvents.length, 1);
    const { eventName, properties } = capturedEvents[0];
    assert.equal(eventName, "$ai_generation");
    assert.ok(properties);
    assert.equal("$ai_input" in properties, false);
    assert.equal("$ai_output_choices" in properties, false);
    assert.deepEqual(properties, {
      $ai_trace_id: "copilot-trace-1",
      $ai_session_id: "copilot-session-1",
      $ai_span_name: "copilot_answer",
      $ai_model: "gpt-4o-mini",
      $ai_provider: "openai",
      $ai_base_url: "https://api.openai.com/v1",
      $ai_latency: 1.42,
      $ai_time_to_first_token: 0.31,
      $ai_max_tokens: 512,
      $ai_image_count: 1,
      $ai_stream: true,
    });
  });

  it("redacts $ai_error to 'AI request failed' when privacy mode is enabled", () => {
    captureAiGeneration({
      sessionId: "ask-session-1",
      traceId: "ask-trace-1",
      spanName: "ask_ai",
      model: "gpt-4o",
      baseUrl: "https://api.openai.com/v1",
      messages: [{ role: "user", content: "Private prompt" }],
      output: "",
      latencySeconds: 0.5,
      error: "Upstream error echoing private prompt snippet",
    });

    assert.equal(capturedEvents.length, 1);
    const { properties } = capturedEvents[0];
    assert.ok(properties);
    assert.equal(properties.$ai_is_error, true);
    assert.equal(properties.$ai_error, "AI request failed");
    assert.equal("$ai_input" in properties, false);
    assert.equal("$ai_output_choices" in properties, false);
  });

  it("supports explicit opt-in content capture via env flag for non-sensitive debugging", () => {
    process.env.NEXT_PUBLIC_POSTHOG_AI_CAPTURE_CONTENT = "true";

    captureAiGeneration({
      sessionId: "debug-session",
      traceId: "debug-trace",
      spanName: "debug_span",
      model: "gpt-4o-mini",
      baseUrl: "https://api.openai.com/v1",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Debug prompt" },
            {
              type: "image_url",
              image_url: { url: "data:image/jpeg;base64,BBBB" },
            },
          ],
        },
      ],
      output: "Debug completion",
      latencySeconds: 0.8,
      error: "Detailed debug error",
    });

    assert.equal(capturedEvents.length, 1);
    const { properties } = capturedEvents[0];
    assert.ok(properties);
    assert.equal(properties.$ai_error, "Detailed debug error");
    assert.deepEqual(properties.$ai_output_choices, [
      { role: "assistant", content: "Debug completion" },
    ]);
    assert.deepEqual(properties.$ai_input, [
      {
        role: "user",
        content: [
          { type: "text", text: "Debug prompt" },
          {
            type: "image_url",
            image_url: { url: "[inline image/jpeg omitted: ~1KB]" },
          },
        ],
      },
    ]);
  });
});

describe("PostHog client initialization privacy defaults", () => {
  it("disables session recording by default and masks all text/inputs as defense-in-depth", () => {
    const desktopOptions = buildPostHogInitOptions(
      "https://eu.i.posthog.com",
      true,
    );
    assert.equal(desktopOptions.disable_session_recording, true);
    assert.deepEqual(desktopOptions.session_recording, {
      maskAllInputs: true,
      maskTextSelector: "*",
    });
    assert.equal(desktopOptions.capture_pageview, false);
    assert.equal(desktopOptions.persistence, "localStorage");

    const webOptions = buildPostHogInitOptions(
      "https://eu.i.posthog.com",
      false,
    );
    assert.equal(webOptions.disable_session_recording, true);
    assert.equal(webOptions.persistence, "localStorage+cookie");
  });
});
