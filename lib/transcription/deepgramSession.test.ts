import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { type SessionState, startDeepgramSession } from "./deepgramSession";

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static throwOnStart = false;
  static isTypeSupported = () => true;

  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  stopCalls = 0;

  constructor(_stream: MediaStream, _opts?: MediaRecorderOptions) {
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
