import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  type AudioRecoveryInfo,
  type SessionState,
  startDeepgramSession,
} from "./deepgramSession";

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
