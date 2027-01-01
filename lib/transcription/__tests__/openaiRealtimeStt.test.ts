import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { classifyErrorCode } from "@/lib/api-errors";
import {
  classifySlicedSttError,
  startOpenAiRealtimeStt,
  startSlicedAudioTranscription,
  transcribeAudioBlob,
  type SlicedAudioErrorMeta,
} from "@/lib/transcription/openaiRealtimeStt";

interface RecordedError {
  err: Error;
  meta?: SlicedAudioErrorMeta;
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static throwOnConstruct: Error | null = null;
  static throwOnStart: Error | null = null;

  static isTypeSupported(): boolean {
    return true;
  }

  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(_stream: MediaStream, opts?: { mimeType?: string }) {
    if (FakeMediaRecorder.throwOnConstruct) {
      throw FakeMediaRecorder.throwOnConstruct;
    }
    this.mimeType = opts?.mimeType ?? "audio/webm";
    FakeMediaRecorder.instances.push(this);
  }

  start(): void {
    if (FakeMediaRecorder.throwOnStart) {
      throw FakeMediaRecorder.throwOnStart;
    }
    this.state = "recording";
  }

  stop(): void {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({
      data: new Blob(["fake-audio-bytes"], { type: this.mimeType }),
    });
    this.onstop?.();
  }
}

const originalFetch = globalThis.fetch;
const originalMediaRecorder = globalThis.MediaRecorder;

function installFakeMediaRecorder() {
  FakeMediaRecorder.instances = [];
  FakeMediaRecorder.throwOnConstruct = null;
  FakeMediaRecorder.throwOnStart = null;
  (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder =
    FakeMediaRecorder;
}

function makeFakeStream(): MediaStream {
  return {} as MediaStream;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 1_500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for condition");
    }
    await sleep(5);
  }
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder =
    originalMediaRecorder;
  FakeMediaRecorder.instances = [];
  FakeMediaRecorder.throwOnConstruct = null;
  FakeMediaRecorder.throwOnStart = null;
});

describe("classifySlicedSttError", () => {
  it("classifies structured HTTP 401, 403, and 404 errors as fatal", () => {
    for (const status of [401, 403, 404]) {
      const err = Object.assign(new Error("request failed"), { status });
      const res = classifySlicedSttError(err);
      assert.equal(res.kind, "fatal");
      assert.equal(res.status, status);
    }
  });

  it("classifies Electron IPC HTTP status text errors accurately", () => {
    assert.deepEqual(
      classifySlicedSttError(
        new Error(
          "Transcription API rejected your key (HTTP 401). Check Settings.",
        ),
      ),
      { kind: "fatal", status: 401, reason: "auth_error" },
    );
    assert.deepEqual(
      classifySlicedSttError(
        new Error(
          "Transcription API rejected your key (HTTP 403). Check Settings.",
        ),
      ),
      { kind: "fatal", status: 403, reason: "auth_error" },
    );
    assert.deepEqual(
      classifySlicedSttError(
        new Error("Transcription error (HTTP 404): Not Found"),
      ),
      { kind: "fatal", status: 404, reason: "http_404" },
    );
    assert.deepEqual(
      classifySlicedSttError(
        new Error("Transcription error (HTTP 429): Too Many Requests"),
      ),
      { kind: "transient", status: 429, reason: "rate_limited" },
    );
    assert.deepEqual(
      classifySlicedSttError(
        new Error("Transcription error (HTTP 408): Request Timeout"),
      ),
      { kind: "transient", status: 408, reason: "timeout" },
    );
    assert.deepEqual(
      classifySlicedSttError(
        new Error("Transcription error (HTTP 503): Service Unavailable"),
      ),
      { kind: "transient", status: 503, reason: "http_5xx" },
    );
    assert.deepEqual(
      classifySlicedSttError(
        new Error("Transcription request timed out after 30s."),
      ),
      { kind: "transient", status: undefined, reason: "timeout" },
    );
  });

  it("classifies MediaRecorder and invalid configuration errors as fatal", () => {
    assert.equal(
      classifySlicedSttError(
        new Error("Could not start MediaRecorder for audio slices."),
      ).kind,
      "fatal",
    );
    assert.equal(
      classifySlicedSttError(new Error("Invalid API key provided.")).kind,
      "fatal",
    );
    assert.equal(
      classifySlicedSttError(
        new Error("STT provider is not configured. Check Settings."),
      ).kind,
      "fatal",
    );
  });

  it("classifies structured 429, 408, 5xx, timeout, and network errors as transient", () => {
    for (const status of [429, 408, 500, 502, 503, 504]) {
      const err = Object.assign(new Error("transient"), { status });
      const res = classifySlicedSttError(err);
      assert.equal(res.kind, "transient");
      assert.equal(res.status, status);
    }
    assert.equal(
      classifySlicedSttError(new TypeError("Failed to fetch")).kind,
      "transient",
    );
    assert.equal(
      classifySlicedSttError(new Error("connect ECONNREFUSED 127.0.0.1:8080"))
        .kind,
      "transient",
    );
  });
});

describe("transcribeAudioBlob", () => {
  it("attaches structured HTTP status on error responses", async () => {
    globalThis.fetch = (async () =>
      new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch;

    await assert.rejects(
      () =>
        transcribeAudioBlob({
          baseUrl: "https://stt.example.com/v1",
          apiKey: "test-key",
          model: "whisper-1",
          blob: new Blob(["audio"], { type: "audio/webm" }),
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal((err as Error & { status?: number }).status, 401);
        assert.match(err.message, /HTTP 401/);
        return true;
      },
    );
  });
});

describe("startSlicedAudioTranscription", () => {
  for (const fatalStatus of [401, 403, 404]) {
    it(`stops immediately on fatal HTTP ${fatalStatus} without scheduling further retries`, async () => {
      installFakeMediaRecorder();
      let fetchCount = 0;
      globalThis.fetch = (async () => {
        fetchCount++;
        return new Response("fatal error", { status: fatalStatus });
      }) as unknown as typeof fetch;

      const errors: RecordedError[] = [];
      const states: Array<"live" | "reconnecting"> = [];
      const handle = startSlicedAudioTranscription({
        stream: makeFakeStream(),
        baseUrl: "https://stt.example.com/v1",
        apiKey: "test-key",
        model: "whisper-1",
        sliceMs: 20,
        retryDelayMs: () => 15,
        onTranscript: () => {},
        onError: (err, meta) => errors.push({ err, meta }),
        onStateChange: (s) => states.push(s),
      });

      await waitFor(() => errors.length === 1);
      const recorderCountAtFailure = FakeMediaRecorder.instances.length;
      await sleep(80);
      handle.stop();

      assert.equal(fetchCount, 1);
      assert.equal(errors.length, 1);
      assert.equal(errors[0].meta?.fatal, true);
      assert.equal(errors[0].meta?.exhausted, false);
      assert.equal(errors[0].meta?.status, fatalStatus);
      assert.equal(classifyErrorCode(errors[0].err), `http_${fatalStatus}`);
      assert.deepEqual(states, []);
      assert.equal(FakeMediaRecorder.instances.length, recorderCountAtFailure);
    });
  }

  it("applies exponential backoff on transient HTTP 429/5xx errors and recovers to live on empty or non-empty transcript", async () => {
    installFakeMediaRecorder();
    const responses: Array<() => Response> = [
      () => new Response("rate limited", { status: 429 }),
      () => new Response("server error", { status: 503 }),
      // Healthy empty transcript should still reset consecutiveFailures and restore "live"
      () =>
        new Response(JSON.stringify({ text: "" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      // Another transient error after recovery must restart backoff at attempt 0
      () => new Response("bad gateway", { status: 502 }),
      () =>
        new Response(JSON.stringify({ text: "hello world" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ];
    let fetchIdx = 0;
    globalThis.fetch = (async () => {
      const factory = responses[Math.min(fetchIdx++, responses.length - 1)];
      return factory();
    }) as unknown as typeof fetch;

    const retryAttempts: number[] = [];
    const errors: RecordedError[] = [];
    const states: Array<"live" | "reconnecting"> = [];
    const transcripts: string[] = [];

    const handle = startSlicedAudioTranscription({
      stream: makeFakeStream(),
      baseUrl: "https://stt.example.com/v1",
      apiKey: "test-key",
      model: "whisper-1",
      sliceMs: 15,
      retryDelayMs: (attempt) => {
        retryAttempts.push(attempt);
        return 25;
      },
      onTranscript: (text) => transcripts.push(text),
      onError: (err, meta) => errors.push({ err, meta }),
      onStateChange: (s) => states.push(s),
    });

    await waitFor(() => transcripts.includes("hello world"));
    handle.stop();

    assert.deepEqual(retryAttempts, [0, 1, 0]);
    assert.deepEqual(states, ["reconnecting", "live", "reconnecting", "live"]);
    assert.deepEqual(transcripts, ["hello world"]);
    assert.equal(errors.length, 3);
    assert.equal(errors[0].meta?.consecutiveFailures, 1);
    assert.equal(errors[0].meta?.fatal, false);
    assert.equal(errors[0].meta?.exhausted, false);
    assert.equal(errors[1].meta?.consecutiveFailures, 2);
    assert.equal(errors[2].meta?.consecutiveFailures, 1);
  });

  it("stops and emits a recovery error after 5 consecutive transient failures", async () => {
    installFakeMediaRecorder();
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount++;
      return new Response("too many requests", { status: 429 });
    }) as unknown as typeof fetch;

    const retryAttempts: number[] = [];
    const errors: RecordedError[] = [];
    const states: Array<"live" | "reconnecting"> = [];

    const handle = startSlicedAudioTranscription({
      stream: makeFakeStream(),
      baseUrl: "https://stt.example.com/v1",
      apiKey: "test-key",
      model: "whisper-1",
      sliceMs: 12,
      retryDelayMs: (attempt) => {
        retryAttempts.push(attempt);
        return 15;
      },
      onTranscript: () => {},
      onError: (err, meta) => errors.push({ err, meta }),
      onStateChange: (s) => states.push(s),
    });

    await waitFor(() => errors.some((e) => e.meta?.exhausted === true));
    const recorderCountAtExhaustion = FakeMediaRecorder.instances.length;
    await sleep(80);
    handle.stop();

    assert.equal(fetchCount, 5);
    assert.deepEqual(retryAttempts, [0, 1, 2, 3]);
    assert.deepEqual(states, ["reconnecting"]);
    assert.equal(errors.length, 5);

    const last = errors[errors.length - 1];
    assert.equal(last.meta?.fatal, false);
    assert.equal(last.meta?.exhausted, true);
    assert.equal(last.meta?.consecutiveFailures, 5);
    assert.equal(last.meta?.status, 429);
    assert.match(last.err.message, /5 failed attempts/i);
    assert.equal(classifyErrorCode(last.err), "rate_limited");
    assert.equal(FakeMediaRecorder.instances.length, recorderCountAtExhaustion);
  });

  it("clears an active backoff timer on stop() so no delayed slice starts afterward", async () => {
    installFakeMediaRecorder();
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount++;
      return new Response("service unavailable", { status: 503 });
    }) as unknown as typeof fetch;

    const errors: RecordedError[] = [];
    const handle = startSlicedAudioTranscription({
      stream: makeFakeStream(),
      baseUrl: "https://stt.example.com/v1",
      apiKey: "test-key",
      model: "whisper-1",
      sliceMs: 15,
      retryDelayMs: () => 50,
      onTranscript: () => {},
      onError: (err, meta) => errors.push({ err, meta }),
    });

    await waitFor(() => errors.length === 1);
    const recorderCountBeforeStop = FakeMediaRecorder.instances.length;
    handle.stop();

    await sleep(100);
    assert.equal(fetchCount, 1);
    assert.equal(FakeMediaRecorder.instances.length, recorderCountBeforeStop);
  });

  it("marks MediaRecorder startup failures as fatal", () => {
    installFakeMediaRecorder();
    FakeMediaRecorder.throwOnStart = new Error("NotSupportedError");

    const errors: RecordedError[] = [];
    startSlicedAudioTranscription({
      stream: makeFakeStream(),
      baseUrl: "https://stt.example.com/v1",
      apiKey: "test-key",
      model: "whisper-1",
      sliceMs: 15,
      onTranscript: () => {},
      onError: (err, meta) => errors.push({ err, meta }),
    });

    assert.equal(errors.length, 1);
    assert.equal(errors[0].meta?.fatal, true);
    assert.equal(errors[0].meta?.exhausted, false);
  });

  it("creates 0 AudioContexts and 0 100ms setInterval loops when getChannelRms is provided", async () => {
    installFakeMediaRecorder();
    const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const origSetInterval = globalThis.setInterval;
    let audioCtxConstructions = 0;
    let intervalCalls = 0;

    class CountingAudioContext {
      constructor() {
        audioCtxConstructions += 1;
      }
    }

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: { AudioContext: CountingAudioContext },
    });
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      intervalCalls += 1;
      return origSetInterval(...args);
    }) as typeof setInterval;

    let uploadedBlobs = 0;
    globalThis.fetch = (async () => {
      uploadedBlobs += 1;
      return new Response(JSON.stringify({ text: "hello world" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    try {
      // 1. Silent RMS (< 0.012) skips upload without constructing AudioContext or setInterval.
      let rmsValue: number | null = 0.002;
      const transcripts: string[] = [];
      const handle = startSlicedAudioTranscription({
        stream: makeFakeStream(),
        baseUrl: "https://stt.example.com/v1",
        apiKey: "test-key",
        model: "whisper-1",
        sliceMs: 60_000,
        getChannelRms: () => rmsValue,
        onTranscript: (t) => transcripts.push(t),
        onError: () => {},
      });

      assert.equal(
        audioCtxConstructions,
        0,
        "must not construct AudioContext when getChannelRms is provided",
      );
      assert.equal(
        intervalCalls,
        0,
        "must not schedule 100ms setInterval when getChannelRms is provided",
      );

      FakeMediaRecorder.instances[0].stop();
      await sleep(30);
      assert.equal(uploadedBlobs, 0, "silent slice should be gated");

      // 2. Non-silent RMS (>= 0.012) uploads slice.
      rmsValue = 0.05;
      FakeMediaRecorder.instances[1].stop();
      await waitFor(() => transcripts.length === 1);
      assert.equal(uploadedBlobs, 1);
      assert.equal(transcripts[0], "hello world");

      // 3. null RMS fails open and uploads slice.
      rmsValue = null;
      FakeMediaRecorder.instances[2].stop();
      await waitFor(() => transcripts.length === 2);
      assert.equal(uploadedBlobs, 2);

      handle.stop();
    } finally {
      globalThis.setInterval = origSetInterval;
      if (origWindow) {
        Object.defineProperty(globalThis, "window", origWindow);
      } else {
        delete (globalThis as Record<string, unknown>).window;
      }
    }
  });
});

describe("OpenAI STT vocabulary prompt forwarding", () => {
  it("forwards prompt in session.update for OpenAI Realtime STT and omits it when absent", () => {
    const sentMessages: string[] = [];
    const OriginalWebSocket = globalThis.WebSocket;

    class FakeWebSocket {
      static OPEN = 1;
      readyState = 1;
      private listeners = new Map<string, Array<(ev?: unknown) => void>>();

      constructor(_url: string, _protocols?: string | string[]) {
        queueMicrotask(() => {
          for (const fn of this.listeners.get("open") ?? []) {
            fn();
          }
        });
      }

      addEventListener(event: string, fn: (ev?: unknown) => void) {
        const list = this.listeners.get(event) ?? [];
        list.push(fn);
        this.listeners.set(event, list);
      }

      send(data: string) {
        sentMessages.push(data);
      }

      close() {
        this.readyState = 3;
      }
    }

    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    try {
      const withPrompt = startOpenAiRealtimeStt({
        token: "sk-test-token",
        model: "gpt-4o-transcribe",
        language: "en",
        prompt: "Key terms: Stripe, Idempotency, gRPC",
        onInterim: () => {},
        onFinal: () => {},
        onError: () => {},
        onClose: () => {},
      });

      const withoutPrompt = startOpenAiRealtimeStt({
        token: "sk-test-token",
        model: "gpt-4o-transcribe",
        onInterim: () => {},
        onFinal: () => {},
        onError: () => {},
        onClose: () => {},
      });

      return Promise.resolve().then(() => {
        withPrompt.close();
        withoutPrompt.close();
        assert.equal(sentMessages.length, 2);

        const firstPayload = JSON.parse(sentMessages[0]) as {
          type: string;
          session: {
            audio: {
              input: {
                transcription: {
                  model: string;
                  language?: string;
                  prompt?: string;
                };
              };
            };
          };
        };
        assert.equal(firstPayload.type, "session.update");
        assert.equal(
          firstPayload.session.audio.input.transcription.prompt,
          "Key terms: Stripe, Idempotency, gRPC",
        );

        const secondPayload = JSON.parse(sentMessages[1]) as {
          session: {
            audio: {
              input: {
                transcription: { prompt?: string };
              };
            };
          };
        };
        assert.equal(
          "prompt" in secondPayload.session.audio.input.transcription,
          false,
        );
      });
    } finally {
      (globalThis as unknown as { WebSocket: unknown }).WebSocket =
        OriginalWebSocket;
    }
  });

  it("forwards prompt through transcribeAudioBlob to fetch FormData", async () => {
    let capturedPrompt: FormDataEntryValue | null = null;
    globalThis.fetch = (async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      assert.ok(init?.body instanceof FormData);
      capturedPrompt = init.body.get("prompt");
      return new Response(JSON.stringify({ text: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const text = await transcribeAudioBlob({
      baseUrl: "https://stt.example.com/v1",
      apiKey: "test-key",
      model: "whisper-1",
      prompt: "Key terms: Snowflake, GraphQL",
      blob: new Blob(["fake-audio"], { type: "audio/webm" }),
    });

    assert.equal(text, "ok");
    assert.equal(capturedPrompt, "Key terms: Snowflake, GraphQL");
  });
});
