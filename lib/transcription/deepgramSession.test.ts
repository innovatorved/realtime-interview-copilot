import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { TranscriptionSegment } from "@/lib/types";
import { DEEPGRAM_RECONNECT_MAX_ATTEMPTS } from "./deepgramLiveConnection";
import {
  type AudioRecoveryInfo,
  type MicChannelStatus,
  type SessionState,
  startDeepgramSession,
} from "./deepgramSession";

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static throwOnStart = false;
  static isTypeSupported = () => true;

  readonly stream: MediaStream;
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  stopCalls = 0;

  constructor(stream: MediaStream, _opts?: MediaRecorderOptions) {
    this.stream = stream;
    FakeMediaRecorder.instances.push(this);
  }

  start() {
    if (FakeMediaRecorder.throwOnStart) {
      throw new Error("MediaRecorder failed to start");
    }
    this.state = "recording";
  }

  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.stopCalls++;
    this.ondataavailable?.({
      data: new Blob(["audio-bytes"], { type: this.mimeType }),
    });
    this.onstop?.();
  }
}

function createFakeMediaStream() {
  let trackStopped = false;
  const audioTrack = {
    stop() {
      trackStopped = true;
    },
    addEventListener() {
      /* noop */
    },
  };
  const stream = {
    getVideoTracks: () => [],
    getAudioTracks: () => [audioTrack],
    getTracks: () => [audioTrack],
  } as unknown as MediaStream;
  return {
    stream,
    isTrackStopped: () => trackStopped,
  };
}

let origWindowDescriptor: PropertyDescriptor | undefined;
let origLocalStorageDescriptor: PropertyDescriptor | undefined;
let origNavigatorDescriptor: PropertyDescriptor | undefined;
let origMediaRecorderDescriptor: PropertyDescriptor | undefined;
let origFetchDescriptor: PropertyDescriptor | undefined;
let mocksInstalled = false;

function restoreGlobal(
  key: string,
  descriptor: PropertyDescriptor | undefined,
) {
  if (descriptor) {
    Object.defineProperty(globalThis, key, descriptor);
  } else {
    delete (globalThis as Record<string, unknown>)[key];
  }
}

function installBrowserMocks(fetchImpl: typeof fetch) {
  if (!mocksInstalled) {
    origWindowDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "window",
    );
    origLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage",
    );
    origNavigatorDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "navigator",
    );
    origMediaRecorderDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "MediaRecorder",
    );
    origFetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    mocksInstalled = true;
  }
  const storage = new Map<string, string>();
  storage.set(
    "byok.runtime.v1",
    JSON.stringify({
      sttProvider: "openai",
      openai: {
        token: "sk-test-token-123456789",
        baseUrl: "https://api.groq.com/openai/v1",
        modelName: "llama-3.3-70b-versatile",
      },
      openaiStt: {
        useLlmKey: true,
        model: "whisper-large-v3",
      },
    }),
  );

  const fakeLocalStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
  };

  const fakeStream = createFakeMediaStream();

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      dispatchEvent: () => true,
    },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: fakeLocalStorage,
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      mediaDevices: {
        getDisplayMedia: async () => fakeStream.stream,
      },
    },
  });
  Object.defineProperty(globalThis, "MediaRecorder", {
    configurable: true,
    writable: true,
    value: FakeMediaRecorder,
  });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: fetchImpl,
  });

  FakeMediaRecorder.instances = [];
  FakeMediaRecorder.throwOnStart = false;

  return { fakeStream };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("openOpenAiSlicedTransport permanent error teardown", () => {
  afterEach(() => {
    if (!mocksInstalled) return;
    restoreGlobal("window", origWindowDescriptor);
    restoreGlobal("localStorage", origLocalStorageDescriptor);
    restoreGlobal("navigator", origNavigatorDescriptor);
    restoreGlobal("MediaRecorder", origMediaRecorderDescriptor);
    restoreGlobal("fetch", origFetchDescriptor);
    mocksInstalled = false;
  });
  for (const status of [401, 403, 404] as const) {
    it(`immediately tears down sliced STT on HTTP ${status} and stops polling`, async () => {
      let transcriptionFetchCalls = 0;
      const { fakeStream } = installBrowserMocks(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (!url.includes("/audio/transcriptions")) {
          return new Response("{}", { status: 200 });
        }
        transcriptionFetchCalls++;
        return new Response(
          JSON.stringify({ error: { message: `Simulated ${status} failure` } }),
          {
            status,
            headers: { "content-type": "application/json" },
          },
        );
      });

      const states: SessionState[] = [];
      const errors: string[] = [];

      const handle = await startDeepgramSession({
        isElectron: false,
        nextSegmentId: () => "seg-1",
        onState: (s) => states.push(s),
        onError: (msg) => errors.push(msg),
        onTranscribedText: () => {},
        onSegment: () => {},
      });

      assert.equal(states[states.length - 1], "live");
      assert.equal(FakeMediaRecorder.instances.length, 1);

      // Trigger the first audio slice completion to initiate upload.
      FakeMediaRecorder.instances[0].stop();
      await flushMicrotasks();

      assert.equal(transcriptionFetchCalls, 1, "should attempt upload once");
      assert.equal(errors.length, 1, "should report the permanent error");
      assert.match(errors[0], new RegExp(`HTTP\\s*${status}`, "i"));
      assert.equal(
        states[states.length - 1],
        "idle",
        `expected teardown to idle on HTTP ${status}`,
      );
      assert.equal(
        fakeStream.isTrackStopped(),
        true,
        "media stream track should be stopped on teardown",
      );

      // Even if the next recorder instance were stopped later, polling is halted.
      const latestRecorder =
        FakeMediaRecorder.instances[FakeMediaRecorder.instances.length - 1];
      assert.equal(latestRecorder.state, "inactive");
      handle.stop();
    });
  }

  it("does not tear down sliced STT on transient HTTP 500 errors", async () => {
    let transcriptionFetchCalls = 0;
    const { fakeStream } = installBrowserMocks(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!url.includes("/audio/transcriptions")) {
        return new Response("{}", { status: 200 });
      }
      transcriptionFetchCalls++;
      return new Response("Internal Server Error", { status: 500 });
    });

    const states: SessionState[] = [];
    const errors: string[] = [];

    const handle = await startDeepgramSession({
      isElectron: false,
      nextSegmentId: () => "seg-1",
      onState: (s) => states.push(s),
      onError: (msg) => errors.push(msg),
      onTranscribedText: () => {},
      onSegment: () => {},
    });

    FakeMediaRecorder.instances[0].stop();
    await flushMicrotasks();

    assert.equal(transcriptionFetchCalls, 1);
    assert.equal(errors.length, 1);
    assert.equal(
      states[states.length - 1],
      "reconnecting",
      "transient 500 should keep sliced STT session alive in reconnecting state",
    );
    assert.equal(fakeStream.isTrackStopped(), false);

    handle.stop();
  });

  it("tears down sliced STT on MediaRecorder startup failure", async () => {
    installBrowserMocks(async () => new Response("ok", { status: 200 }));
    FakeMediaRecorder.throwOnStart = true;

    const states: SessionState[] = [];
    const errors: string[] = [];

    const handle = await startDeepgramSession({
      isElectron: false,
      nextSegmentId: () => "seg-1",
      onState: (s) => states.push(s),
      onError: (msg) => errors.push(msg),
      onTranscribedText: () => {},
      onSegment: () => {},
    });

    assert.equal(errors.length, 1);
    assert.match(errors[0], /MediaRecorder/i);
    assert.equal(states[states.length - 1], "idle");
    handle.stop();
  });

  it("wires getChannelRms to sliced STT for both channels with 0 extra AudioContexts", async () => {
    let transcriptionFetchCalls = 0;
    installBrowserMocks(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/audio/transcriptions")) {
        transcriptionFetchCalls += 1;
        return new Response(JSON.stringify({ text: "spoken words" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 200 });
    });

    const micFakeStream = createFakeMediaStream();
    (
      globalThis.navigator as unknown as {
        mediaDevices: {
          getDisplayMedia: () => Promise<MediaStream>;
          getUserMedia: () => Promise<MediaStream>;
        };
      }
    ).mediaDevices.getUserMedia = async () => micFakeStream.stream;

    let audioCtxConstructions = 0;
    class CountingAudioContext {
      constructor() {
        audioCtxConstructions += 1;
      }
    }
    (globalThis.window as unknown as Record<string, unknown>).AudioContext =
      CountingAudioContext;

    const rmsReads: string[] = [];
    const rmsByChannel: Record<"system" | "mic", number> = {
      system: 0.001, // silent -> gated
      mic: 0.06, // speech -> uploaded
    };

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: true,
      nextSegmentId: () => "seg-dual",
      onState: () => {},
      onError: () => {},
      onTranscribedText: () => {},
      onSegment: () => {},
      getChannelRms: (channel) => {
        rmsReads.push(channel);
        return rmsByChannel[channel];
      },
    });

    await flushMicrotasks();

    // Both system and mic sliced STT recorders started with 0 AudioContexts created.
    assert.equal(FakeMediaRecorder.instances.length, 2);
    assert.equal(
      audioCtxConstructions,
      0,
      "sliced STT must create 0 AudioContexts when getChannelRms is provided",
    );

    // Stop system recorder (silent RMS -> skipped) and mic recorder (speech RMS -> uploaded).
    FakeMediaRecorder.instances[0].stop();
    FakeMediaRecorder.instances[1].stop();
    await flushMicrotasks();

    assert.deepEqual(rmsReads, ["system", "mic"]);
    assert.equal(
      transcriptionFetchCalls,
      1,
      "only non-silent mic slice should upload while silent system slice is gated",
    );

    handle.stop();
  });

  describe("dual-channel onStateChange isolation", () => {
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    let origSetTimeoutDescriptor: PropertyDescriptor | undefined;
    let origClearTimeoutDescriptor: PropertyDescriptor | undefined;
    let timerMocksInstalled = false;

    interface PendingTimer {
      id: number;
      fn: () => void;
      delay: number;
      cancelled: boolean;
    }

    function installDualChannelSlicedHarness(fetchImpl: typeof fetch) {
      installBrowserMocks(fetchImpl);
      const systemStream = createControllableStream({ label: "System Audio" });
      const micStream = createControllableStream({
        deviceId: "mic-1",
        label: "Built-in Microphone",
      });
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        writable: true,
        value: {
          mediaDevices: {
            getDisplayMedia: async () => systemStream.stream,
            getUserMedia: async () => micStream.stream,
          },
        },
      });

      const pendingTimers: PendingTimer[] = [];
      let nextTimerId = 20_000;
      if (!timerMocksInstalled) {
        origSetTimeoutDescriptor = Object.getOwnPropertyDescriptor(
          globalThis,
          "setTimeout",
        );
        origClearTimeoutDescriptor = Object.getOwnPropertyDescriptor(
          globalThis,
          "clearTimeout",
        );
        timerMocksInstalled = true;
      }
      Object.defineProperty(globalThis, "setTimeout", {
        configurable: true,
        writable: true,
        value: ((fn: (...args: unknown[]) => void, delay?: number) => {
          if (typeof delay === "number" && delay >= 500) {
            const id = nextTimerId++;
            pendingTimers.push({
              id,
              fn: () => fn(),
              delay,
              cancelled: false,
            });
            return id as unknown as ReturnType<typeof setTimeout>;
          }
          return realSetTimeout(fn, delay);
        }) as typeof setTimeout,
      });
      Object.defineProperty(globalThis, "clearTimeout", {
        configurable: true,
        writable: true,
        value: ((id: ReturnType<typeof setTimeout>) => {
          const numeric = Number(id);
          const entry = pendingTimers.find((t) => t.id === numeric);
          if (entry) {
            entry.cancelled = true;
            return;
          }
          realClearTimeout(id);
        }) as typeof clearTimeout,
      });

      return {
        systemStream,
        micStream,
        latestRecorderFor: (stream: MediaStream) => {
          const matches = FakeMediaRecorder.instances.filter(
            (r) => r.stream === stream && r.state === "recording",
          );
          const recorder = matches[matches.length - 1];
          assert.ok(recorder, "expected an active recorder for stream");
          return recorder;
        },
        activeTimers: () => pendingTimers.filter((t) => !t.cancelled),
        runTimer: async (timer: PendingTimer) => {
          assert.equal(
            timer.cancelled,
            false,
            "expected timer not to be cancelled",
          );
          timer.cancelled = true;
          timer.fn();
          await flushMicrotasks();
        },
      };
    }

    afterEach(() => {
      if (timerMocksInstalled) {
        restoreGlobal("setTimeout", origSetTimeoutDescriptor);
        restoreGlobal("clearTimeout", origClearTimeoutDescriptor);
        timerMocksInstalled = false;
      }
    });

    it("keeps global SessionState at live when microphone hits a transient HTTP 500 error", async () => {
      let transcriptionFetchCalls = 0;
      const env = installDualChannelSlicedHarness(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (!url.includes("/audio/transcriptions")) {
          return new Response("{}", { status: 200 });
        }
        transcriptionFetchCalls += 1;
        return new Response("Internal Server Error", { status: 500 });
      });

      const states: SessionState[] = [];
      const errors: string[] = [];
      const micStatuses: MicChannelStatus[] = [];

      const handle = await startDeepgramSession({
        isElectron: false,
        initialMicEnabled: true,
        nextSegmentId: () => "seg-mic-500",
        onState: (s) => states.push(s),
        onError: (msg) => errors.push(msg),
        onMicStatus: (status) => micStatuses.push(status),
        onTranscribedText: () => {},
        onSegment: () => {},
      });

      await flushMicrotasks();
      assert.equal(states[states.length - 1], "live");

      // Trigger a transient HTTP 500 on the microphone channel only.
      env.latestRecorderFor(env.micStream.stream).stop();
      await flushMicrotasks();

      assert.equal(transcriptionFetchCalls, 1);
      assert.equal(
        states[states.length - 1],
        "live",
        "transient mic HTTP 500 must not switch global SessionState to reconnecting",
      );
      assert.equal(
        states.includes("reconnecting"),
        false,
        "global SessionState should never enter reconnecting from mic failure",
      );
      assert.equal(errors.length, 0);
      assert.equal(env.systemStream.isTrackStopped(), false);
      assert.equal(env.micStream.isTrackStopped(), false);
      assert.equal(micStatuses[micStatuses.length - 1], "active");

      handle.stop();
    });

    it("does not overwrite a paused system SessionState when microphone recovers after backoff", async () => {
      let nextStatus = 500;
      let nextText = "";
      let transcriptionFetchCalls = 0;

      const env = installDualChannelSlicedHarness(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (!url.includes("/audio/transcriptions")) {
          return new Response("{}", { status: 200 });
        }
        transcriptionFetchCalls += 1;
        if (nextStatus !== 200) {
          return new Response("Internal Server Error", { status: nextStatus });
        }
        return new Response(JSON.stringify({ text: nextText }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });

      const states: SessionState[] = [];
      const segments: TranscriptionSegment[] = [];

      const handle = await startDeepgramSession({
        isElectron: false,
        initialMicEnabled: true,
        nextSegmentId: () => `seg-paused-${segments.length + 1}`,
        onState: (s) => states.push(s),
        onError: () => {},
        onTranscribedText: () => {},
        onSegment: (seg) => segments.push(seg),
      });

      await flushMicrotasks();
      assert.equal(states[states.length - 1], "live");

      // 1. Mic hits a transient HTTP 500 and enters its internal backoff.
      nextStatus = 500;
      env.latestRecorderFor(env.micStream.stream).stop();
      await flushMicrotasks();
      assert.equal(states[states.length - 1], "live");

      // 2. System audio track ends -> global SessionState becomes paused.
      env.systemStream.triggerEnded();
      await flushMicrotasks();
      assert.equal(states[states.length - 1], "paused");

      // 3. Mic finishes backoff and succeeds on its next upload.
      const backoffTimers = env.activeTimers().filter((t) => t.delay < 4_000);
      assert.equal(backoffTimers.length, 1);
      await env.runTimer(backoffTimers[0]);

      nextStatus = 200;
      nextText = "candidate follow-up";
      env.latestRecorderFor(env.micStream.stream).stop();
      await flushMicrotasks();

      assert.equal(transcriptionFetchCalls, 2);
      assert.equal(
        states[states.length - 1],
        "paused",
        "mic recovery upload must not overwrite paused system SessionState",
      );

      handle.stop();
    });

    it("does not overwrite a reconnecting system SessionState when microphone recovers after backoff", async () => {
      let nextStatus = 500;
      let nextText = "";
      let transcriptionFetchCalls = 0;

      const env = installDualChannelSlicedHarness(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (!url.includes("/audio/transcriptions")) {
          return new Response("{}", { status: 200 });
        }
        transcriptionFetchCalls += 1;
        if (nextStatus !== 200) {
          return new Response("Internal Server Error", { status: nextStatus });
        }
        return new Response(JSON.stringify({ text: nextText }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });

      const states: SessionState[] = [];

      const handle = await startDeepgramSession({
        isElectron: false,
        initialMicEnabled: true,
        nextSegmentId: () => "seg-reconnecting",
        onState: (s) => states.push(s),
        onError: () => {},
        onTranscribedText: () => {},
        onSegment: () => {},
      });

      await flushMicrotasks();
      assert.equal(states[states.length - 1], "live");

      // 1. Mic hits transient HTTP 500 -> enters mic backoff; global state stays live.
      nextStatus = 500;
      env.latestRecorderFor(env.micStream.stream).stop();
      await flushMicrotasks();
      assert.equal(states[states.length - 1], "live");

      // 2. System hits transient HTTP 500 -> global state transitions to reconnecting.
      env.latestRecorderFor(env.systemStream.stream).stop();
      await flushMicrotasks();
      assert.equal(states[states.length - 1], "reconnecting");

      // 3. Run only the mic backoff timer (scheduled first) and complete a healthy mic upload.
      const backoffTimers = env.activeTimers().filter((t) => t.delay < 4_000);
      assert.equal(backoffTimers.length, 2);
      await env.runTimer(backoffTimers[0]);

      nextStatus = 200;
      nextText = "mic recovered while system reconnecting";
      env.latestRecorderFor(env.micStream.stream).stop();
      await flushMicrotasks();

      assert.equal(transcriptionFetchCalls, 3);
      assert.equal(
        states[states.length - 1],
        "reconnecting",
        "mic recovery upload must not overwrite reconnecting system SessionState",
      );

      handle.stop();
    });

    it("still transitions global SessionState between reconnecting and live for system channel failures and recoveries", async () => {
      let nextStatus = 500;
      let nextText = "";
      let transcriptionFetchCalls = 0;

      const env = installDualChannelSlicedHarness(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (!url.includes("/audio/transcriptions")) {
          return new Response("{}", { status: 200 });
        }
        transcriptionFetchCalls += 1;
        if (nextStatus !== 200) {
          return new Response("Internal Server Error", { status: nextStatus });
        }
        return new Response(JSON.stringify({ text: nextText }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });

      const states: SessionState[] = [];
      const segments: TranscriptionSegment[] = [];

      const handle = await startDeepgramSession({
        isElectron: false,
        nextSegmentId: () => `seg-sys-${segments.length + 1}`,
        onState: (s) => states.push(s),
        onError: () => {},
        onTranscribedText: () => {},
        onSegment: (seg) => segments.push(seg),
      });

      await flushMicrotasks();
      assert.equal(states[states.length - 1], "live");

      // System transient HTTP 500 -> global state enters reconnecting.
      nextStatus = 500;
      env.latestRecorderFor(env.systemStream.stream).stop();
      await flushMicrotasks();
      assert.equal(states[states.length - 1], "reconnecting");

      // System finishes backoff and uploads successfully -> global state recovers to live.
      const backoffTimers = env.activeTimers().filter((t) => t.delay < 4_000);
      assert.equal(backoffTimers.length, 1);
      await env.runTimer(backoffTimers[0]);

      nextStatus = 200;
      nextText = "interviewer recovered question";
      env.latestRecorderFor(env.systemStream.stream).stop();
      await flushMicrotasks();

      assert.equal(transcriptionFetchCalls, 2);
      assert.equal(states[states.length - 1], "live");
      assert.equal(segments.length, 1);
      assert.equal(segments[0].text, "interviewer recovered question");

      handle.stop();
    });
  });
});

describe("deepgramSession interim text isolation", () => {
  class FakeWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    static instances: FakeWebSocket[] = [];

    readyState = FakeWebSocket.OPEN;
    private listeners = new Map<string, Set<(ev: unknown) => void>>();

    constructor(_url: string, _protocols?: string | string[]) {
      FakeWebSocket.instances.push(this);
      queueMicrotask(() => {
        this.dispatch("open", {});
      });
    }

    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }

    private dispatch(type: string, ev: unknown) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn(ev);
      }
    }

    send(_data: unknown) {}

    close() {
      this.readyState = FakeWebSocket.CLOSED;
    }

    emitMessage(payload: unknown) {
      this.dispatch("message", { data: JSON.stringify(payload) });
    }
  }

  let origWebSocketDescriptor: PropertyDescriptor | undefined;

  afterEach(() => {
    if (origWebSocketDescriptor !== undefined) {
      restoreGlobal("WebSocket", origWebSocketDescriptor);
      origWebSocketDescriptor = undefined;
    } else if (
      "WebSocket" in globalThis &&
      (globalThis as { WebSocket?: unknown }).WebSocket === FakeWebSocket
    ) {
      delete (globalThis as Record<string, unknown>).WebSocket;
    }
    if (!mocksInstalled) return;
    restoreGlobal("window", origWindowDescriptor);
    restoreGlobal("localStorage", origLocalStorageDescriptor);
    restoreGlobal("navigator", origNavigatorDescriptor);
    restoreGlobal("MediaRecorder", origMediaRecorderDescriptor);
    restoreGlobal("fetch", origFetchDescriptor);
    mocksInstalled = false;
  });

  it("emits only interim caption via onInterimText without concatenating finalizedText on partial words", async () => {
    installBrowserMocks(async () => new Response("{}", { status: 200 }));
    localStorage.setItem(
      "byok.runtime.v1",
      JSON.stringify({
        sttProvider: "deepgram",
        deepgram: {
          token: "dg-test-token-123456789",
          baseUrl: "https://api.deepgram.com",
          model: "nova-3",
        },
      }),
    );

    origWebSocketDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "WebSocket",
    );
    FakeWebSocket.instances = [];
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      writable: true,
      value: FakeWebSocket,
    });

    const finalizedUpdates: string[] = [];
    const interimUpdates: string[] = [];
    const segments: Array<{ id: string; text: string; isFinal: boolean }> = [];
    let counter = 0;

    const handle = await startDeepgramSession({
      isElectron: false,
      initialText: "Existing finalized history",
      initialMicEnabled: false,
      nextSegmentId: () => `seg-${counter++}`,
      onState: () => {},
      onError: () => {},
      onTranscribedText: (updater) => {
        finalizedUpdates.push(updater(finalizedUpdates.at(-1) ?? ""));
      },
      onInterimText: (text) => {
        interimUpdates.push(text);
      },
      onSegment: (seg) => {
        segments.push({ id: seg.id, text: seg.text, isFinal: seg.isFinal });
      },
    });

    await flushMicrotasks();
    assert.equal(FakeWebSocket.instances.length, 1);
    const ws = FakeWebSocket.instances[0];

    // Emit two interim results on the system channel.
    ws.emitMessage({
      type: "Results",
      is_final: false,
      speech_final: false,
      channel: { alternatives: [{ transcript: "how do you", words: [] }] },
    });
    ws.emitMessage({
      type: "Results",
      is_final: false,
      speech_final: false,
      channel: {
        alternatives: [{ transcript: "how do you scale Redis", words: [] }],
      },
    });

    assert.equal(
      finalizedUpdates.length,
      0,
      "onTranscribedText must not be called for interim updates",
    );
    assert.deepEqual(interimUpdates, ["how do you", "how do you scale Redis"]);
    assert.equal(segments.length, 2);
    assert.equal(segments[0].isFinal, false);
    assert.equal(segments[1].isFinal, false);
    assert.equal(segments[0].id, segments[1].id);

    // Emit final result: clears interim text and appends to finalizedText.
    ws.emitMessage({
      type: "Results",
      is_final: true,
      speech_final: true,
      channel: {
        alternatives: [{ transcript: "How do you scale Redis?", words: [] }],
      },
    });

    assert.deepEqual(interimUpdates, [
      "how do you",
      "how do you scale Redis",
      "",
    ]);
    assert.deepEqual(finalizedUpdates, [
      "Existing finalized history How do you scale Redis?",
    ]);
    assert.equal(segments[2].isFinal, true);
    assert.equal(segments[2].id, segments[0].id);

    handle.stop();
  });
});

class FakeWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readonly protocols: string | string[] | undefined;
  readyState = 0;
  sent: Array<string | Blob> = [];
  closed = false;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, fn: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  send(data: string | Blob) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
  }

  emitOpen() {
    this.readyState = FakeWebSocket.OPEN;
    for (const fn of this.listeners.get("open") ?? []) fn({});
  }

  emitMessage(data: string) {
    for (const fn of this.listeners.get("message") ?? []) fn({ data });
  }

  emitError() {
    for (const fn of this.listeners.get("error") ?? []) fn({});
  }

  emitClose(code = 1006, reason = "network_drop") {
    this.readyState = FakeWebSocket.CLOSED;
    for (const fn of this.listeners.get("close") ?? []) fn({ code, reason });
  }
}

class FakeAudioContext {
  state = "running";
  destination = {};
  audioWorklet = {
    addModule: async () => {},
  };
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createGain() {
    return { gain: { value: 0 }, connect() {}, disconnect() {} };
  }
  async resume() {
    this.state = "running";
  }
  async close() {
    this.state = "closed";
  }
}

class FakeAudioWorkletNode {
  port = {
    onmessage: null as ((ev: { data: ArrayBuffer }) => void) | null,
    postMessage() {},
  };
  connect() {}
  disconnect() {}
}

describe("dual-channel mic reconnection and system reconnect recovery", () => {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  let origCreateObjectURL: typeof URL.createObjectURL | undefined;
  let origRevokeObjectURL: typeof URL.revokeObjectURL | undefined;

  interface PendingTimer {
    id: number;
    fn: () => void;
    delay: number;
    cancelled: boolean;
  }
  let pendingTimers: PendingTimer[] = [];
  let nextTimerId = 10_000;

  function saveAndDefine(key: string, value: unknown) {
    if (!savedDescriptors.has(key)) {
      savedDescriptors.set(
        key,
        Object.getOwnPropertyDescriptor(globalThis, key),
      );
    }
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }

  function installDualChannelMocks(byokConfig: Record<string, unknown>) {
    FakeWebSocket.instances = [];
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.throwOnStart = false;
    pendingTimers = [];
    nextTimerId = 10_000;

    const storage = new Map<string, string>();
    storage.set("byok.runtime.v1", JSON.stringify(byokConfig));

    const systemStream = createFakeMediaStream();
    const micStream = createFakeMediaStream();

    saveAndDefine("window", {
      dispatchEvent: () => true,
      AudioContext: FakeAudioContext,
    });
    saveAndDefine("AudioWorkletNode", FakeAudioWorkletNode);
    saveAndDefine("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    });
    saveAndDefine("navigator", {
      mediaDevices: {
        getDisplayMedia: async () => systemStream.stream,
        getUserMedia: async () => micStream.stream,
      },
    });
    saveAndDefine("MediaRecorder", FakeMediaRecorder);
    saveAndDefine("WebSocket", FakeWebSocket);
    saveAndDefine("fetch", async () => new Response("{}", { status: 200 }));

    origCreateObjectURL = URL.createObjectURL;
    origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = () => "blob:fake-worklet";
    URL.revokeObjectURL = () => {};

    saveAndDefine("setTimeout", ((
      fn: (...args: unknown[]) => void,
      delay?: number,
    ) => {
      if (typeof delay === "number" && delay >= 500) {
        const id = nextTimerId++;
        pendingTimers.push({
          id,
          fn: () => fn(),
          delay,
          cancelled: false,
        });
        return id as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(fn, delay);
    }) as typeof setTimeout);
    saveAndDefine("clearTimeout", ((id: ReturnType<typeof setTimeout>) => {
      const numeric = Number(id);
      const entry = pendingTimers.find((t) => t.id === numeric);
      if (entry) {
        entry.cancelled = true;
        return;
      }
      realClearTimeout(id);
    }) as typeof clearTimeout);

    return {
      storage,
      systemStream,
      micStream,
      activeTimers: () => pendingTimers.filter((t) => !t.cancelled),
      runTimer: async (timer: PendingTimer) => {
        assert.equal(
          timer.cancelled,
          false,
          "expected timer not to be cancelled",
        );
        timer.cancelled = true;
        timer.fn();
        await flushMicrotasks();
      },
    };
  }

  afterEach(() => {
    for (const [key, desc] of savedDescriptors.entries()) {
      restoreGlobal(key, desc);
    }
    savedDescriptors.clear();
    if (origCreateObjectURL) {
      URL.createObjectURL = origCreateObjectURL;
      origCreateObjectURL = undefined;
    }
    if (origRevokeObjectURL) {
      URL.revokeObjectURL = origRevokeObjectURL;
      origRevokeObjectURL = undefined;
    }
    pendingTimers = [];
  });

  it("reconnects Deepgram micRt on close and error without dropping mic stream and resets backoff on clean open", async () => {
    const env = installDualChannelMocks({
      sttProvider: "deepgram",
      deepgram: {
        token: "dg-test-key-123456",
        baseUrl: "https://api.deepgram.com",
        model: "nova-3",
      },
    });

    const states: SessionState[] = [];
    const micStatuses: Array<{ status: MicChannelStatus; message?: string }> =
      [];
    const segments: TranscriptionSegment[] = [];
    let segIdx = 0;

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: true,
      nextSegmentId: () => `seg-${++segIdx}`,
      onState: (s) => states.push(s),
      onError: () => {},
      onTranscribedText: () => {},
      onSegment: (seg) => segments.push(seg),
      onMicStatus: (status, message) => micStatuses.push({ status, message }),
    });
    await flushMicrotasks();

    assert.equal(FakeWebSocket.instances.length, 2);
    const [sysWs, micWs1] = FakeWebSocket.instances;
    sysWs.emitOpen();
    micWs1.emitOpen();
    assert.equal(states[states.length - 1], "live");
    assert.equal(micStatuses[micStatuses.length - 1]?.status, "active");

    // Transient close on mic socket schedules reconnect while keeping mic stream open.
    micWs1.emitClose();
    assert.equal(env.micStream.isTrackStopped(), false);
    assert.equal(
      micStatuses.some((m) => m.status === "unavailable"),
      false,
      "mic should not become unavailable on first transient close",
    );
    assert.equal(env.activeTimers().length, 1);
    const firstTimer = env.activeTimers()[0];
    assert.ok(firstTimer.delay >= 1000 && firstTimer.delay < 1500);

    await env.runTimer(firstTimer);
    assert.equal(FakeWebSocket.instances.length, 3);
    const micWs2 = FakeWebSocket.instances[2];
    micWs2.emitOpen();
    micWs2.emitMessage(
      JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "candidate recovered" }] },
      }),
    );
    assert.equal(segments.length, 1);
    assert.equal(segments[0].audioChannel, "mic");
    assert.equal(segments[0].text, "candidate recovered");

    // Subsequent error after a clean open should start backoff from attempt 0 again.
    micWs2.emitError();
    assert.equal(env.micStream.isTrackStopped(), false);
    assert.equal(env.activeTimers().length, 1);
    const secondTimer = env.activeTimers()[0];
    assert.ok(
      secondTimer.delay >= 1000 && secondTimer.delay < 1500,
      "mic reconnect attempt counter should reset on clean open",
    );

    await env.runTimer(secondTimer);
    assert.equal(FakeWebSocket.instances.length, 4);
    const micWs3 = FakeWebSocket.instances[3];
    micWs3.emitOpen();
    micWs3.emitMessage(
      JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "after error recovery" }] },
      }),
    );
    assert.equal(segments.length, 2);
    assert.equal(segments[1].text, "after error recovery");

    handle.stop();
  });

  it("reconnects OpenAI Realtime micRt on close and error without dropping mic stream", async () => {
    const env = installDualChannelMocks({
      sttProvider: "openai",
      openai: {
        token: "sk-openai-live-test-123456",
        baseUrl: "https://api.openai.com/v1",
        modelName: "gpt-4o",
      },
      openaiStt: {
        useLlmKey: true,
        model: "gpt-4o-transcribe",
      },
    });

    const micStatuses: Array<{ status: MicChannelStatus; message?: string }> =
      [];
    const segments: TranscriptionSegment[] = [];
    let segIdx = 0;

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: true,
      nextSegmentId: () => `seg-${++segIdx}`,
      onState: () => {},
      onError: () => {},
      onTranscribedText: () => {},
      onSegment: (seg) => segments.push(seg),
      onMicStatus: (status, message) => micStatuses.push({ status, message }),
    });
    await flushMicrotasks();

    assert.equal(FakeWebSocket.instances.length, 2);
    const [sysWs, micWs1] = FakeWebSocket.instances;
    sysWs.emitOpen();
    micWs1.emitOpen();
    await flushMicrotasks();

    // Simulate OpenAI Realtime close on mic channel.
    micWs1.emitClose();
    assert.equal(env.micStream.isTrackStopped(), false);
    assert.equal(
      micStatuses.some((m) => m.status === "unavailable"),
      false,
    );
    assert.equal(env.activeTimers().length, 1);

    await env.runTimer(env.activeTimers()[0]);
    assert.equal(FakeWebSocket.instances.length, 3);
    const micWs2 = FakeWebSocket.instances[2];
    micWs2.emitOpen();
    await flushMicrotasks();

    micWs2.emitMessage(
      JSON.stringify({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "item-1",
        transcript: "openai mic resumed",
      }),
    );
    assert.equal(segments.length, 1);
    assert.equal(segments[0].audioChannel, "mic");
    assert.equal(segments[0].text, "openai mic resumed");

    // Simulate OpenAI Realtime error on mic channel.
    micWs2.emitError();
    assert.equal(env.micStream.isTrackStopped(), false);
    assert.equal(env.activeTimers().length, 1);

    await env.runTimer(env.activeTimers()[0]);
    assert.equal(FakeWebSocket.instances.length, 4);
    FakeWebSocket.instances[3].emitOpen();
    await flushMicrotasks();

    handle.stop();
  });

  it("marks mic unavailable after DEEPGRAM_RECONNECT_MAX_ATTEMPTS while system audio keeps running", async () => {
    const env = installDualChannelMocks({
      sttProvider: "deepgram",
      deepgram: {
        token: "dg-test-key-123456",
        baseUrl: "https://api.deepgram.com",
        model: "nova-3",
      },
    });

    const states: SessionState[] = [];
    const micStatuses: Array<{ status: MicChannelStatus; message?: string }> =
      [];
    const segments: TranscriptionSegment[] = [];
    let segIdx = 0;

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: true,
      nextSegmentId: () => `seg-${++segIdx}`,
      onState: (s) => states.push(s),
      onError: () => {},
      onTranscribedText: () => {},
      onSegment: (seg) => segments.push(seg),
      onMicStatus: (status, message) => micStatuses.push({ status, message }),
    });
    await flushMicrotasks();

    const [sysWs, initialMicWs] = FakeWebSocket.instances;
    sysWs.emitOpen();
    initialMicWs.emitOpen();

    let currentMicWs = initialMicWs;
    for (
      let attempt = 0;
      attempt < DEEPGRAM_RECONNECT_MAX_ATTEMPTS;
      attempt++
    ) {
      currentMicWs.emitClose();
      assert.equal(
        env.micStream.isTrackStopped(),
        false,
        `mic stream should stay open during retry ${attempt + 1}`,
      );
      assert.equal(env.activeTimers().length, 1);
      await env.runTimer(env.activeTimers()[0]);
      currentMicWs =
        FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    }

    // One more failure after max attempts exhausts retries and marks mic unavailable.
    currentMicWs.emitClose();
    assert.equal(env.activeTimers().length, 0);
    assert.equal(env.micStream.isTrackStopped(), true);
    assert.equal(micStatuses[micStatuses.length - 1]?.status, "unavailable");

    // System channel must still be live and producing interviewer segments.
    assert.equal(states[states.length - 1], "live");
    assert.equal(env.systemStream.isTrackStopped(), false);
    sysWs.emitMessage(
      JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "interviewer continues" }] },
      }),
    );
    assert.equal(segments.length, 1);
    assert.equal(segments[0].audioChannel, "system");
    assert.equal(segments[0].text, "interviewer continues");

    handle.stop();
  });

  it("cancels pending mic reconnect timer immediately on setMicEnabled(false) and stop()", async () => {
    const env = installDualChannelMocks({
      sttProvider: "deepgram",
      deepgram: {
        token: "dg-test-key-123456",
        baseUrl: "https://api.deepgram.com",
        model: "nova-3",
      },
    });

    const micStatuses: Array<{ status: MicChannelStatus; message?: string }> =
      [];

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: true,
      nextSegmentId: () => "seg-1",
      onState: () => {},
      onError: () => {},
      onTranscribedText: () => {},
      onSegment: () => {},
      onMicStatus: (status, message) => micStatuses.push({ status, message }),
    });
    await flushMicrotasks();

    const [sysWs, micWs1] = FakeWebSocket.instances;
    sysWs.emitOpen();
    micWs1.emitOpen();

    // Drop mic socket -> pending timer scheduled.
    micWs1.emitClose();
    assert.equal(env.activeTimers().length, 1);

    // Muting mic cancels the pending reconnect timer immediately.
    await handle.setMicEnabled(false);
    assert.equal(env.activeTimers().length, 0);
    assert.equal(micStatuses[micStatuses.length - 1]?.status, "muted");
    assert.equal(FakeWebSocket.instances.length, 2);

    // Re-enable mic, drop it again, then stop() the whole session.
    await handle.setMicEnabled(true);
    await flushMicrotasks();
    assert.equal(FakeWebSocket.instances.length, 3);
    const micWs2 = FakeWebSocket.instances[2];
    micWs2.emitOpen();
    micWs2.emitClose();
    assert.equal(env.activeTimers().length, 1);

    handle.stop();
    assert.equal(env.activeTimers().length, 0);
    assert.equal(FakeWebSocket.instances.length, 3);
  });

  it("reopens an enabled micRt with disconnected transport using refreshed BYOK config during reconnectLive", async () => {
    const env = installDualChannelMocks({
      sttProvider: "deepgram",
      deepgram: {
        token: "dg-initial-token-123456",
        baseUrl: "https://api.deepgram.com",
        model: "nova-3",
      },
    });

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: true,
      nextSegmentId: () => "seg-1",
      onState: () => {},
      onError: () => {},
      onTranscribedText: () => {},
      onSegment: () => {},
    });
    await flushMicrotasks();

    assert.equal(FakeWebSocket.instances.length, 2);
    const [sysWs1, micWs1] = FakeWebSocket.instances;
    sysWs1.emitOpen();
    micWs1.emitOpen();

    // Both channels drop during a network outage.
    sysWs1.emitClose();
    micWs1.emitClose();
    assert.equal(env.activeTimers().length, 2);
    const [sysTimer, micTimer] = env.activeTimers();

    // Refresh BYOK token in localStorage before system reconnect runs.
    env.storage.set(
      "byok.runtime.v1",
      JSON.stringify({
        sttProvider: "deepgram",
        deepgram: {
          token: "dg-refreshed-token-999999",
          baseUrl: "https://api.deepgram.com",
          model: "nova-3",
        },
      }),
    );

    // Run only the system reconnectLive timer.
    await env.runTimer(sysTimer);

    // Both system and mic should have reopened with the refreshed token, and the
    // stale mic reconnect timer should have been cancelled.
    assert.equal(micTimer.cancelled, true);
    assert.equal(env.activeTimers().length, 0);
    assert.equal(FakeWebSocket.instances.length, 4);
    const sysWs2 = FakeWebSocket.instances[2];
    const micWs2 = FakeWebSocket.instances[3];
    assert.deepEqual(sysWs2.protocols, ["token", "dg-refreshed-token-999999"]);
    assert.deepEqual(micWs2.protocols, ["token", "dg-refreshed-token-999999"]);
    assert.match(sysWs2.url, /diarize=true/);
    assert.doesNotMatch(micWs2.url, /diarize=true/);

    handle.stop();
  });

  it("emits an idle-accurate error message without asking the user to stop recording when systemRt exhausts retries", async () => {
    const env = installDualChannelMocks({
      sttProvider: "deepgram",
      deepgram: {
        token: "dg-test-key-123456",
        baseUrl: "https://api.deepgram.com",
        model: "nova-3",
      },
    });

    const states: SessionState[] = [];
    const errors: string[] = [];

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: false,
      nextSegmentId: () => "seg-1",
      onState: (s) => states.push(s),
      onError: (msg) => errors.push(msg),
      onTranscribedText: () => {},
      onSegment: () => {},
    });
    await flushMicrotasks();

    let currentSysWs = FakeWebSocket.instances[0];
    currentSysWs.emitOpen();
    assert.equal(states[states.length - 1], "live");

    for (
      let attempt = 0;
      attempt < DEEPGRAM_RECONNECT_MAX_ATTEMPTS;
      attempt++
    ) {
      currentSysWs.emitClose();
      assert.equal(states[states.length - 1], "reconnecting");
      assert.equal(env.activeTimers().length, 1);
      await env.runTimer(env.activeTimers()[0]);
      currentSysWs =
        FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    }

    // Final failure exhausts retries -> emits error and tears down to idle.
    currentSysWs.emitClose();
    assert.equal(states[states.length - 1], "idle");
    assert.equal(errors.length, 1);
    assert.match(errors[0], /stopped/i);
    assert.match(errors[0], /click start/i);
    assert.doesNotMatch(errors[0], /please stop/i);

    handle.stop();
  });
});

function createControllableStream(opts?: {
  deviceId?: string;
  label?: string;
}) {
  let trackStopped = false;
  let readyState: "live" | "ended" = "live";
  const listeners = new Map<string, Set<() => void>>();

  const audioTrack = {
    enabled: true,
    label: opts?.label ?? "MacBook Pro Microphone",
    get readyState() {
      return readyState;
    },
    getSettings: () => ({ deviceId: opts?.deviceId ?? "default" }),
    stop() {
      trackStopped = true;
      readyState = "ended";
    },
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
  };

  const stream = {
    getVideoTracks: () => [],
    getAudioTracks: () => [audioTrack],
    getTracks: () => [audioTrack],
  } as unknown as MediaStream;

  return {
    stream,
    isTrackStopped: () => trackStopped,
    triggerEnded() {
      readyState = "ended";
      for (const fn of [...(listeners.get("ended") ?? [])]) {
        fn();
      }
    },
  };
}

describe("audio device auto-recovery, system pause/reconnect, and mic switching", () => {
  afterEach(() => {
    if (!mocksInstalled) return;
    restoreGlobal("window", origWindowDescriptor);
    restoreGlobal("localStorage", origLocalStorageDescriptor);
    restoreGlobal("navigator", origNavigatorDescriptor);
    restoreGlobal("MediaRecorder", origMediaRecorderDescriptor);
    restoreGlobal("fetch", origFetchDescriptor);
    mocksInstalled = false;
  });

  function installRecoveryMocks(config?: {
    displayStreams?: Array<ReturnType<typeof createControllableStream>>;
    getUserMediaImpl?: (
      constraints: MediaStreamConstraints,
    ) => Promise<MediaStream>;
    enumerateDevicesImpl?: () => Promise<MediaDeviceInfo[]>;
  }) {
    installBrowserMocks(async () => new Response("{}", { status: 200 }));
    const displayQueue = config?.displayStreams ?? [
      createControllableStream({ label: "System Audio" }),
    ];
    let displayIndex = 0;
    let displayCalls = 0;
    const deviceChangeListeners = new Set<() => void>();

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: {
        mediaDevices: {
          getDisplayMedia: async () => {
            displayCalls++;
            const item =
              displayQueue[Math.min(displayIndex++, displayQueue.length - 1)];
            return item.stream;
          },
          getUserMedia:
            config?.getUserMediaImpl ??
            (async () =>
              createControllableStream({
                deviceId: "default",
                label: "MacBook Pro Microphone",
              }).stream),
          enumerateDevices: config?.enumerateDevicesImpl ?? (async () => []),
          addEventListener(type: string, fn: () => void) {
            if (type === "devicechange") deviceChangeListeners.add(fn);
          },
          removeEventListener(type: string, fn: () => void) {
            if (type === "devicechange") deviceChangeListeners.delete(fn);
          },
        },
      },
    });

    return {
      getDisplayCalls: () => displayCalls,
      fireDeviceChange: () => {
        for (const fn of [...deviceChangeListeners]) {
          fn();
        }
      },
      getDeviceChangeListenerCount: () => deviceChangeListeners.size,
    };
  }

  it("pauses system audio non-destructively when system track ends and restores on reconnectAudio()", async () => {
    const firstSystem = createControllableStream({ label: "System Audio 1" });
    const secondSystem = createControllableStream({ label: "System Audio 2" });
    const micStream = createControllableStream({
      deviceId: "mic-1",
      label: "MacBook Pro Microphone",
    });

    const mocks = installRecoveryMocks({
      displayStreams: [firstSystem, secondSystem],
      getUserMediaImpl: async () => micStream.stream,
    });

    const states: SessionState[] = [];
    const recoveries: AudioRecoveryInfo[] = [];
    let transcript = "Existing interview transcript";

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: true,
      initialText: transcript,
      deviceChangeDebounceMs: 25,
      nextSegmentId: () => "seg-1",
      onState: (s) => states.push(s),
      onError: () => {},
      onTranscribedText: (updater) => {
        transcript = updater(transcript);
      },
      onSegment: () => {},
      onAudioRecovery: (info) => recoveries.push(info),
    });

    assert.equal(states[states.length - 1], "live");

    // System audio track ends mid-interview.
    firstSystem.triggerEnded();
    await flushMicrotasks();

    assert.equal(
      states[states.length - 1],
      "paused",
      "system track ended should transition to paused instead of idle",
    );
    assert.equal(
      transcript,
      "Existing interview transcript",
      "transcript text must be preserved",
    );
    assert.match(
      recoveries[recoveries.length - 1]?.notice ?? "",
      /System audio paused/i,
    );

    // Clicking reconnect restores system audio without ending the session.
    await handle.reconnectAudio();
    await flushMicrotasks();

    assert.equal(mocks.getDisplayCalls(), 2);
    assert.equal(states[states.length - 1], "live");
    assert.equal(transcript, "Existing interview transcript");

    handle.stop();
    assert.equal(mocks.getDeviceChangeListenerCount(), 0);
  });

  it("debounces rapid devicechange bursts and auto-recovers mic with OS-default fallback without dropping system audio", async () => {
    const systemStream = createControllableStream({ label: "System Audio" });
    const airpodsStream = createControllableStream({
      deviceId: "airpods-pro",
      label: "AirPods Pro",
    });
    const fallbackStream = createControllableStream({
      deviceId: "default",
      label: "MacBook Pro Microphone",
    });

    let airpodsAvailable = true;
    const getUserMediaCalls: MediaStreamConstraints[] = [];

    const mocks = installRecoveryMocks({
      displayStreams: [systemStream],
      getUserMediaImpl: async (constraints) => {
        getUserMediaCalls.push(constraints);
        const audio = constraints.audio as MediaTrackConstraints;
        if (audio?.deviceId && !airpodsAvailable) {
          const err = new Error("Requested device not found");
          err.name = "OverconstrainedError";
          throw err;
        }
        return audio?.deviceId ? airpodsStream.stream : fallbackStream.stream;
      },
      enumerateDevicesImpl: async () =>
        [
          {
            deviceId: "default",
            groupId: "g1",
            kind: "audioinput",
            label: "MacBook Pro Microphone",
            toJSON: () => ({}),
          },
        ] as MediaDeviceInfo[],
    });

    const states: SessionState[] = [];
    const recoveries: AudioRecoveryInfo[] = [];

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: true,
      initialMicDeviceId: "airpods-pro",
      deviceChangeDebounceMs: 30,
      nextSegmentId: () => "seg-1",
      onState: (s) => states.push(s),
      onError: () => {},
      onTranscribedText: () => {},
      onSegment: () => {},
      onAudioRecovery: (info) => recoveries.push(info),
    });

    await flushMicrotasks();
    assert.equal(getUserMediaCalls.length, 1);
    assert.deepEqual(
      (getUserMediaCalls[0].audio as MediaTrackConstraints).deviceId,
      { exact: "airpods-pro" },
    );

    // Simulate Bluetooth headset disconnect + rapid burst of devicechange events.
    airpodsAvailable = false;
    airpodsStream.triggerEnded();
    mocks.fireDeviceChange();
    mocks.fireDeviceChange();
    mocks.fireDeviceChange();

    // Wait past the 30ms debounce window.
    await new Promise((r) => setTimeout(r, 80));
    await flushMicrotasks();

    // System audio stayed alive the entire time.
    assert.equal(systemStream.isTrackStopped(), false);
    assert.equal(states[states.length - 1], "live");

    // Only one recovery attempt occurred: 1 exact attempt (failed) + 1 fallback attempt (succeeded).
    assert.equal(getUserMediaCalls.length, 3);
    assert.equal(
      (getUserMediaCalls[2].audio as MediaTrackConstraints).deviceId,
      undefined,
    );

    const lastRecovery = recoveries[recoveries.length - 1];
    assert.match(
      lastRecovery?.notice ?? "",
      /Switched automatically after AirPods Pro disconnected/i,
    );
    assert.equal(lastRecovery?.activeMicLabel, "MacBook Pro Microphone");

    handle.stop();
  });

  it("switches active microphone mid-session via setMicDeviceId without stopping system audio", async () => {
    const systemStream = createControllableStream({ label: "System Audio" });
    const builtInMic = createControllableStream({
      deviceId: "default",
      label: "MacBook Pro Microphone",
    });
    const usbMic = createControllableStream({
      deviceId: "shure-mv7",
      label: "Shure MV7 USB Microphone",
    });

    const getUserMediaCalls: MediaStreamConstraints[] = [];
    installRecoveryMocks({
      displayStreams: [systemStream],
      getUserMediaImpl: async (constraints) => {
        getUserMediaCalls.push(constraints);
        const audio = constraints.audio as MediaTrackConstraints;
        const dev = audio?.deviceId as { exact?: string } | undefined;
        return dev?.exact === "shure-mv7" ? usbMic.stream : builtInMic.stream;
      },
    });

    const states: SessionState[] = [];
    const recoveries: AudioRecoveryInfo[] = [];

    const handle = await startDeepgramSession({
      isElectron: false,
      initialMicEnabled: true,
      deviceChangeDebounceMs: 25,
      nextSegmentId: () => "seg-1",
      onState: (s) => states.push(s),
      onError: () => {},
      onTranscribedText: () => {},
      onSegment: () => {},
      onAudioRecovery: (info) => recoveries.push(info),
    });

    await flushMicrotasks();
    assert.equal(getUserMediaCalls.length, 1);

    await handle.setMicDeviceId("shure-mv7");
    await flushMicrotasks();

    assert.equal(getUserMediaCalls.length, 2);
    assert.deepEqual(
      (getUserMediaCalls[1].audio as MediaTrackConstraints).deviceId,
      { exact: "shure-mv7" },
    );
    assert.equal(builtInMic.isTrackStopped(), true);
    assert.equal(systemStream.isTrackStopped(), false);
    assert.equal(states[states.length - 1], "live");
    assert.equal(
      recoveries[recoveries.length - 1]?.activeMicLabel,
      "Shure MV7 USB Microphone",
    );

    handle.stop();
  });
});
