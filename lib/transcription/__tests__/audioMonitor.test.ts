import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  AUDIO_RMS_SCALE,
  createAudioLevelStore,
  createSharedAudioMonitor,
  SILENCE_HANGOVER_MS,
} from "@/lib/transcription/audioMonitor";
import { startOpenAiAudioPcm } from "@/lib/transcription/openaiAudioPcm";

interface FakeAudioNode {
  connectedTo: unknown[];
  disconnected: boolean;
  connect: (dest: unknown) => void;
  disconnect: () => void;
}

function makeFakeNode(): FakeAudioNode {
  return {
    connectedTo: [],
    disconnected: false,
    connect(dest: unknown) {
      this.connectedTo.push(dest);
    },
    disconnect() {
      this.disconnected = true;
    },
  };
}

class FakeAnalyserNode implements FakeAudioNode {
  connectedTo: unknown[] = [];
  disconnected = false;
  fftSize = 512;
  smoothingTimeConstant = 0;
  currentAmplitude = 0;

  connect(dest: unknown) {
    this.connectedTo.push(dest);
  }
  disconnect() {
    this.disconnected = true;
  }
  getByteTimeDomainData(buf: Uint8Array) {
    // Amplitude in [0, 1] maps symmetrically around 128 so RMS === currentAmplitude.
    const delta = Math.round(this.currentAmplitude * 128);
    const val = Math.max(0, Math.min(255, 128 + delta));
    buf.fill(val);
  }
}

class FakeBiquadFilterNode implements FakeAudioNode {
  connectedTo: unknown[] = [];
  disconnected = false;
  type: BiquadFilterType = "lowpass";
  frequency = { value: 0 };
  Q = { value: 0 };

  connect(dest: unknown) {
    this.connectedTo.push(dest);
  }
  disconnect() {
    this.disconnected = true;
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];

  state: AudioContextState = "running";
  sampleRate: number;
  closed = false;
  sources: Array<FakeAudioNode & { stream: MediaStream }> = [];
  filters: FakeBiquadFilterNode[] = [];
  analysers: FakeAnalyserNode[] = [];
  gains: Array<FakeAudioNode & { gain: { value: number } }> = [];
  destination = makeFakeNode();
  addModuleCalls = 0;
  audioWorklet = {
    addModule: async (_url: string) => {
      this.addModuleCalls += 1;
    },
  };

  constructor(opts?: { sampleRate?: number }) {
    this.sampleRate = opts?.sampleRate ?? 48_000;
    FakeAudioContext.instances.push(this);
  }

  async resume() {
    this.state = "running";
  }

  async close() {
    this.closed = true;
    this.state = "closed";
  }

  createMediaStreamSource(stream: MediaStream) {
    const node = Object.assign(makeFakeNode(), { stream });
    this.sources.push(node);
    return node as unknown as MediaStreamAudioSourceNode;
  }

  createBiquadFilter() {
    const node = new FakeBiquadFilterNode();
    this.filters.push(node);
    return node as unknown as BiquadFilterNode;
  }

  createAnalyser() {
    const node = new FakeAnalyserNode();
    this.analysers.push(node);
    return node as unknown as AnalyserNode;
  }

  createGain() {
    const node = Object.assign(makeFakeNode(), { gain: { value: 1 } });
    this.gains.push(node);
    return node as unknown as GainNode;
  }
}

class FakeAudioWorkletNode implements FakeAudioNode {
  static instances: FakeAudioWorkletNode[] = [];
  connectedTo: unknown[] = [];
  disconnected = false;
  port = {
    onmessage: null as ((ev: MessageEvent<ArrayBuffer>) => void) | null,
    postMessage: (_msg: unknown) => {},
  };

  constructor(_ctx: AudioContext, _name: string, _opts?: unknown) {
    FakeAudioWorkletNode.instances.push(this);
  }

  connect(dest: unknown) {
    this.connectedTo.push(dest);
  }
  disconnect() {
    this.disconnected = true;
  }
}

describe("SharedAudioMonitor and AudioLevelStore", () => {
  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  const globalKeys = [
    "window",
    "document",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "AudioWorkletNode",
  ];

  let rafCallbacks = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  let docHidden = false;
  let docListeners = new Map<string, Set<() => void>>();

  function saveAndInstallEnv() {
    for (const key of globalKeys) {
      if (!savedDescriptors.has(key)) {
        savedDescriptors.set(
          key,
          Object.getOwnPropertyDescriptor(globalThis, key),
        );
      }
    }

    FakeAudioContext.instances = [];
    FakeAudioWorkletNode.instances = [];
    rafCallbacks = new Map();
    nextRafId = 1;
    docHidden = false;
    docListeners = new Map();

    const fakeDoc = {
      get hidden() {
        return docHidden;
      },
      get visibilityState() {
        return docHidden ? "hidden" : "visible";
      },
      addEventListener(type: string, fn: () => void) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchVisibilityChange(hidden: boolean) {
        docHidden = hidden;
        const set = docListeners.get("visibilitychange");
        if (set) {
          for (const fn of set) fn();
        }
      },
    };

    const raf = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    };
    const cancelRaf = (id: number) => {
      rafCallbacks.delete(id);
    };

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: fakeDoc,
    });
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: raf,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      writable: true,
      value: cancelRaf,
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        AudioContext: FakeAudioContext,
        requestAnimationFrame: raf,
        cancelAnimationFrame: cancelRaf,
      },
    });
    Object.defineProperty(globalThis, "AudioWorkletNode", {
      configurable: true,
      writable: true,
      value: FakeAudioWorkletNode,
    });

    return {
      fakeDoc,
      flushRaf(timestampMs: number) {
        const entries = Array.from(rafCallbacks.entries());
        rafCallbacks.clear();
        for (const [, cb] of entries) {
          cb(timestampMs);
        }
      },
      pendingRafCount: () => rafCallbacks.size,
    };
  }

  afterEach(() => {
    for (const [key, desc] of savedDescriptors.entries()) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    savedDescriptors.clear();
    FakeAudioContext.instances = [];
    FakeAudioWorkletNode.instances = [];
  });

  it("shares a single AudioContext across system and mic branches and detaches each independently", () => {
    const env = saveAndInstallEnv();
    const store = createAudioLevelStore();
    const speakingEvents: boolean[] = [];

    const monitor = createSharedAudioMonitor({
      store,
      isSystemEnabled: () => true,
      onSpeakingChange: (s) => speakingEvents.push(s),
      onSilenceHangover: () => {},
    });

    const systemStream = { id: "sys" } as unknown as MediaStream;
    const micStream = { id: "mic" } as unknown as MediaStream;

    monitor.attachSystem(systemStream);
    monitor.attachMic(micStream);

    // Only 1 shared AudioContext should be constructed for both channels.
    assert.equal(FakeAudioContext.instances.length, 1);
    const ctx = FakeAudioContext.instances[0];
    assert.equal(ctx.sources.length, 2);
    assert.equal(ctx.filters.length, 1, "only system channel gets a bandpass");
    assert.equal(ctx.filters[0].type, "bandpass");
    assert.equal(ctx.filters[0].frequency.value, 1100);
    assert.equal(ctx.filters[0].Q.value, 0.7);
    assert.equal(ctx.analysers.length, 2);
    assert.equal(ctx.closed, false);

    // Drive amplitudes on both branches and tick rAF.
    ctx.analysers[0].currentAmplitude = 0.1; // display = 0.45
    ctx.analysers[1].currentAmplitude = 0.05; // display = 0.225
    env.flushRaf(100);

    assert.ok(Math.abs(store.getSystemLevel() - 0.1 * AUDIO_RMS_SCALE) < 0.02);
    assert.ok(Math.abs(store.getMicLevel() - 0.05 * AUDIO_RMS_SCALE) < 0.02);

    // Detaching mic disconnects only the mic branch and keeps shared AudioContext open.
    monitor.detachMic();
    assert.equal(ctx.sources[1].disconnected, true);
    assert.equal(ctx.analysers[1].disconnected, true);
    assert.equal(ctx.sources[0].disconnected, false);
    assert.equal(ctx.analysers[0].disconnected, false);
    assert.equal(ctx.closed, false);
    assert.equal(store.getMicLevel(), 0);

    // System branch continues updating levels on the shared AudioContext.
    ctx.analysers[0].currentAmplitude = 0.18;
    env.flushRaf(200);
    assert.ok(Math.abs(store.getSystemLevel() - 0.18 * AUDIO_RMS_SCALE) < 0.02);

    // Detaching system now closes the shared AudioContext cleanly.
    monitor.detachSystem();
    assert.equal(ctx.sources[0].disconnected, true);
    assert.equal(ctx.filters[0].disconnected, true);
    assert.equal(ctx.analysers[0].disconnected, true);
    assert.equal(ctx.closed, true);
    assert.equal(store.getSystemLevel(), 0);
    assert.equal(env.pendingRafCount(), 0);
  });

  it("exposes peak RMS per channel via consumeChannelPeakRms and resets after consumption", () => {
    const env = saveAndInstallEnv();
    const store = createAudioLevelStore();
    const monitor = createSharedAudioMonitor({
      store,
      isSystemEnabled: () => true,
      onSpeakingChange: () => {},
      onSilenceHangover: () => {},
    });

    monitor.attachSystem({ id: "sys" } as unknown as MediaStream);
    const ctx = FakeAudioContext.instances[0];
    ctx.analysers[0].currentAmplitude = 0.08;
    env.flushRaf(100);

    // Even if current audio drops to silence before slice end, peak RMS remembers the speech.
    ctx.analysers[0].currentAmplitude = 0;
    const peak1 = monitor.consumeChannelPeakRms("system");
    assert.ok(peak1 !== null && peak1 >= 0.07);

    // Next consumption with ongoing silence returns ~0.
    const peak2 = monitor.consumeChannelPeakRms("system");
    assert.equal(peak2, 0);

    // Unattached channel returns null (fail-open).
    assert.equal(monitor.consumeChannelPeakRms("mic"), null);

    monitor.stopAll();
  });

  it("pauses rAF visual meter updates when document.hidden is true while keeping system VAD active", async () => {
    const env = saveAndInstallEnv();
    const store = createAudioLevelStore();
    let systemStoreNotifications = 0;
    store.subscribeSystem(() => {
      systemStoreNotifications += 1;
    });

    const speakingEvents: boolean[] = [];
    let hangoverCount = 0;
    const monitor = createSharedAudioMonitor({
      store,
      isSystemEnabled: () => true,
      onSpeakingChange: (s) => speakingEvents.push(s),
      onSilenceHangover: () => {
        hangoverCount += 1;
      },
    });

    monitor.attachSystem({ id: "sys" } as unknown as MediaStream);
    const ctx = FakeAudioContext.instances[0];

    // Visible: speech starts and updates visual store.
    ctx.analysers[0].currentAmplitude = 0.1;
    env.flushRaf(100);
    assert.equal(speakingEvents[speakingEvents.length - 1], true);
    const notificationsBeforeHide = systemStoreNotifications;

    // Hide document: rAF must be cancelled and visual store notifications must stop (0 Hz).
    env.fakeDoc.dispatchVisibilityChange(true);
    assert.equal(env.pendingRafCount(), 0);

    // Drop audio to silence while hidden; wait past SILENCE_HANGOVER_MS + 200ms fallback cadence.
    ctx.analysers[0].currentAmplitude = 0;
    await new Promise((r) => setTimeout(r, SILENCE_HANGOVER_MS + 300));

    assert.equal(
      systemStoreNotifications,
      notificationsBeforeHide,
      "visual level meter store must receive 0 notifications while hidden",
    );
    assert.equal(
      speakingEvents[speakingEvents.length - 1],
      false,
      "hidden VAD fallback must transition isSpeaking to false",
    );
    assert.equal(
      hangoverCount,
      1,
      "hidden VAD fallback must trigger onSilenceHangover after 900ms",
    );

    // Show document again: rAF resumes and delivers visual level updates.
    env.fakeDoc.dispatchVisibilityChange(false);
    assert.equal(env.pendingRafCount(), 1);
    ctx.analysers[0].currentAmplitude = 0.15;
    env.flushRaf(200);
    assert.ok(systemStoreNotifications > notificationsBeforeHide);

    monitor.stopAll();
  });

  it("shares a single 24 kHz AudioContext across dual-channel OpenAI Realtime PCM", async () => {
    saveAndInstallEnv();

    const sysHandle = await startOpenAiAudioPcm(
      { id: "sys" } as unknown as MediaStream,
      () => {},
    );
    const micHandle = await startOpenAiAudioPcm(
      { id: "mic" } as unknown as MediaStream,
      () => {},
    );

    assert.equal(
      FakeAudioContext.instances.length,
      1,
      "dual-channel PCM should share 1 24 kHz AudioContext",
    );
    const ctx = FakeAudioContext.instances[0];
    assert.equal(ctx.sampleRate, 24_000);
    assert.equal(ctx.addModuleCalls, 1, "worklet module should load once");
    assert.equal(ctx.sources.length, 2);
    assert.equal(FakeAudioWorkletNode.instances.length, 2);

    // Stopping mic keeps the shared PCM AudioContext open for system.
    micHandle.stop();
    assert.equal(ctx.closed, false);

    // Stopping system closes the shared PCM AudioContext.
    sysHandle.stop();
    assert.equal(ctx.closed, true);
  });
});
