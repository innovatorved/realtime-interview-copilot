/**
 * Shared dual-channel WebAudio monitor and external ref-backed level store.
 *
 * Consolidates system (bandpass + analyser) and microphone (analyser) monitoring
 * onto a single lazily-created AudioContext, drives UI level meters from a
 * single 66ms-throttled requestAnimationFrame loop (pausing visual updates to
 * 0 Hz when document.hidden is true), keeps system-channel VAD active via a
 * lightweight 200ms fallback interval only while hidden, and exposes per-channel
 * peak RMS for sliced STT silence gating without extra AudioContexts.
 */

import type { AudioChannel } from "@/lib/types";

export const AUDIO_RMS_SCALE = 4.5;
export const AUDIO_LEVEL_CHANGE_THRESHOLD = 0.02;
export const SPEECH_THRESHOLD = 0.045;
export const SILENCE_HANGOVER_MS = 900;
export const LEVEL_METER_RAF_THROTTLE_MS = 66;
export const HIDDEN_VAD_INTERVAL_MS = 200;

type Listener = () => void;

export interface AudioLevelStore {
  subscribeSystem: (listener: Listener) => () => void;
  getSystemLevel: () => number;
  subscribeMic: (listener: Listener) => () => void;
  getMicLevel: () => number;
  getServerSnapshot: () => number;
  setSystemLevel: (level: number) => void;
  setMicLevel: (level: number) => void;
}

export function createAudioLevelStore(): AudioLevelStore {
  let systemLevel = 0;
  let micLevel = 0;
  const systemListeners = new Set<Listener>();
  const micListeners = new Set<Listener>();

  const subscribeSystem = (listener: Listener) => {
    systemListeners.add(listener);
    return () => {
      systemListeners.delete(listener);
    };
  };

  const subscribeMic = (listener: Listener) => {
    micListeners.add(listener);
    return () => {
      micListeners.delete(listener);
    };
  };

  const setSystemLevel = (next: number) => {
    if (Object.is(systemLevel, next)) return;
    systemLevel = next;
    for (const listener of systemListeners) {
      listener();
    }
  };

  const setMicLevel = (next: number) => {
    if (Object.is(micLevel, next)) return;
    micLevel = next;
    for (const listener of micListeners) {
      listener();
    }
  };

  return {
    subscribeSystem,
    getSystemLevel: () => systemLevel,
    subscribeMic,
    getMicLevel: () => micLevel,
    getServerSnapshot: () => 0,
    setSystemLevel,
    setMicLevel,
  };
}

export const DEFAULT_AUDIO_LEVEL_STORE: AudioLevelStore =
  createAudioLevelStore();

interface SystemBranch {
  source: MediaStreamAudioSourceNode;
  bandpass: BiquadFilterNode;
  analyser: AnalyserNode;
  buffer: Uint8Array<ArrayBuffer>;
  peakRms: number;
}

interface MicBranch {
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  buffer: Uint8Array<ArrayBuffer>;
  peakRms: number;
}

export interface SharedAudioMonitorOptions {
  store: AudioLevelStore;
  isSystemEnabled: () => boolean;
  getSilenceHangoverMs?: () => number;
  onSpeakingChange: (speaking: boolean) => void;
  onSilenceHangover: () => void;
}

export interface SharedAudioMonitor {
  attachSystem: (stream: MediaStream | null) => void;
  detachSystem: () => void;
  attachMic: (stream: MediaStream | null) => void;
  detachMic: () => void;
  setSystemEnabled: (enabled: boolean) => void;
  consumeChannelPeakRms: (channel: AudioChannel) => number | null;
  stopAll: () => void;
}

function computeAnalyserRms(
  analyser: AnalyserNode,
  buffer: Uint8Array<ArrayBuffer>,
): number {
  analyser.getByteTimeDomainData(buffer);
  let sumSq = 0;
  for (let i = 0; i < buffer.length; i++) {
    const v = (buffer[i] - 128) / 128;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / buffer.length);
}

function getAudioContextConstructor(): typeof AudioContext | undefined {
  if (typeof window === "undefined") return undefined;
  return (
    window.AudioContext
  );
}

function isDocumentHidden(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.hidden || document.visibilityState === "hidden");
}

function safeDisconnect(node: AudioNode | null | undefined): void {
  if (!node) return;
  try {
    node.disconnect();
  } catch {
    /* ignore */
  }
}

export function createSharedAudioMonitor(
  options: SharedAudioMonitorOptions,
): SharedAudioMonitor {
  const {
    store,
    isSystemEnabled,
    getSilenceHangoverMs,
    onSpeakingChange,
    onSilenceHangover,
  } = options;

  let ctx: AudioContext | null = null;
  let systemBranch: SystemBranch | null = null;
  let micBranch: MicBranch | null = null;

  let rafId: number | null = null;
  let lastSampleMs = -Infinity;
  let hiddenTimer: ReturnType<typeof setInterval> | null = null;
  let visibilityBound = false;

  let lastSystemLevel = 0;
  let lastMicLevel = 0;
  let localSpeaking = false;
  let lastSpeechMs = 0;

  const hasAnyBranch = () => systemBranch !== null || micBranch !== null;

  const cancelRafLoop = () => {
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
    }
  };

  const clearHiddenTimer = () => {
    if (hiddenTimer !== null) {
      clearInterval(hiddenTimer);
      hiddenTimer = null;
    }
  };

  const evaluateSystemVad = (display: number) => {
    const now = Date.now();
    if (display >= SPEECH_THRESHOLD) {
      lastSpeechMs = now;
      if (!localSpeaking) {
        localSpeaking = true;
        onSpeakingChange(true);
      }
    } else if (
      localSpeaking &&
      now - lastSpeechMs >=
        (getSilenceHangoverMs ? getSilenceHangoverMs() : SILENCE_HANGOVER_MS)
    ) {
      localSpeaking = false;
      onSpeakingChange(false);
      onSilenceHangover();
    }
  };

  const sampleVisibleTick = () => {
    if (systemBranch) {
      if (!isSystemEnabled()) {
        if (lastSystemLevel !== 0) {
          lastSystemLevel = 0;
          store.setSystemLevel(0);
        }
        if (localSpeaking) {
          localSpeaking = false;
          onSpeakingChange(false);
        }
      } else {
        const rms = computeAnalyserRms(
          systemBranch.analyser,
          systemBranch.buffer,
        );
        if (rms > systemBranch.peakRms) {
          systemBranch.peakRms = rms;
        }
        const display = Math.min(1, rms * AUDIO_RMS_SCALE);
        if (
          Math.abs(display - lastSystemLevel) >= AUDIO_LEVEL_CHANGE_THRESHOLD ||
          (display === 0 && lastSystemLevel !== 0)
        ) {
          lastSystemLevel = display;
          store.setSystemLevel(display);
        }
        evaluateSystemVad(display);
      }
    }

    if (micBranch) {
      const rms = computeAnalyserRms(micBranch.analyser, micBranch.buffer);
      if (rms > micBranch.peakRms) {
        micBranch.peakRms = rms;
      }
      const display = Math.min(1, rms * AUDIO_RMS_SCALE);
      if (
        Math.abs(display - lastMicLevel) >= AUDIO_LEVEL_CHANGE_THRESHOLD ||
        (display === 0 && lastMicLevel !== 0)
      ) {
        lastMicLevel = display;
        store.setMicLevel(display);
      }
    }
  };

  const sampleHiddenTick = () => {
    if (!hasAnyBranch()) {
      clearHiddenTimer();
      return;
    }

    if (systemBranch) {
      if (!isSystemEnabled()) {
        if (localSpeaking) {
          localSpeaking = false;
          onSpeakingChange(false);
        }
      } else {
        const rms = computeAnalyserRms(
          systemBranch.analyser,
          systemBranch.buffer,
        );
        if (rms > systemBranch.peakRms) {
          systemBranch.peakRms = rms;
        }
        const display = Math.min(1, rms * AUDIO_RMS_SCALE);
        evaluateSystemVad(display);
      }
    }

    if (micBranch) {
      const rms = computeAnalyserRms(micBranch.analyser, micBranch.buffer);
      if (rms > micBranch.peakRms) {
        micBranch.peakRms = rms;
      }
    }
  };

  const rafTick = (now: number) => {
    rafId = null;
    if (!hasAnyBranch() || isDocumentHidden()) {
      return;
    }
    if (now - lastSampleMs >= LEVEL_METER_RAF_THROTTLE_MS) {
      lastSampleMs = now;
      sampleVisibleTick();
    }
    if (
      hasAnyBranch() &&
      !isDocumentHidden() &&
      typeof requestAnimationFrame === "function"
    ) {
      rafId = requestAnimationFrame(rafTick);
    }
  };

  const syncScheduler = () => {
    if (!hasAnyBranch()) {
      cancelRafLoop();
      clearHiddenTimer();
      return;
    }

    if (isDocumentHidden()) {
      cancelRafLoop();
      if (hiddenTimer === null) {
        hiddenTimer = setInterval(sampleHiddenTick, HIDDEN_VAD_INTERVAL_MS);
      }
      return;
    }

    clearHiddenTimer();
    if (rafId === null) {
      lastSampleMs = -Infinity;
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(rafTick);
      }
    }
  };

  const handleVisibilityChange = () => {
    syncScheduler();
  };

  const bindVisibilityListener = () => {
    if (
      visibilityBound ||
      typeof document === "undefined" ||
      typeof document.addEventListener !== "function"
    ) {
      return;
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    visibilityBound = true;
  };

  const unbindVisibilityListener = () => {
    if (
      !visibilityBound ||
      typeof document === "undefined" ||
      typeof document.removeEventListener !== "function"
    ) {
      return;
    }
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    visibilityBound = false;
  };

  const closeContextIfIdle = () => {
    if (hasAnyBranch()) return;
    cancelRafLoop();
    clearHiddenTimer();
    unbindVisibilityListener();
    if (ctx) {
      const closing = ctx;
      ctx = null;
      closing.close().catch(() => {
        /* ignore */
      });
    }
  };

  const ensureAudioContext = (): AudioContext | null => {
    if (ctx && ctx.state !== "closed") {
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {
          /* best-effort */
        });
      }
      return ctx;
    }
    const AudioCtxCtor = getAudioContextConstructor();
    if (!AudioCtxCtor) return null;
    ctx = new AudioCtxCtor();
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {
        /* best-effort */
      });
    }
    return ctx;
  };

  const detachSystem = () => {
    if (systemBranch) {
      safeDisconnect(systemBranch.source);
      safeDisconnect(systemBranch.bandpass);
      safeDisconnect(systemBranch.analyser);
      systemBranch = null;
    }
    lastSystemLevel = 0;
    localSpeaking = false;
    lastSpeechMs = 0;
    store.setSystemLevel(0);
    onSpeakingChange(false);
    closeContextIfIdle();
  };

  const detachMic = () => {
    if (micBranch) {
      safeDisconnect(micBranch.source);
      safeDisconnect(micBranch.analyser);
      micBranch = null;
    }
    lastMicLevel = 0;
    store.setMicLevel(0);
    closeContextIfIdle();
  };

  const attachSystem = (stream: MediaStream | null) => {
    detachSystem();
    if (!stream || typeof window === "undefined") return;

    let source: MediaStreamAudioSourceNode | null = null;
    let bandpass: BiquadFilterNode | null = null;
    let analyser: AnalyserNode | null = null;

    try {
      const audioCtx = ensureAudioContext();
      if (!audioCtx) return;

      source = audioCtx.createMediaStreamSource(stream);
      bandpass = audioCtx.createBiquadFilter();
      bandpass.type = "bandpass";
      bandpass.frequency.value = 1100;
      bandpass.Q.value = 0.7;

      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.25;

      source.connect(bandpass);
      bandpass.connect(analyser);

      systemBranch = {
        source,
        bandpass,
        analyser,
        buffer: new Uint8Array(analyser.fftSize),
        peakRms: 0,
      };
      lastSystemLevel = 0;
      localSpeaking = false;
      lastSpeechMs = 0;

      bindVisibilityListener();
      syncScheduler();
    } catch {
      safeDisconnect(source);
      safeDisconnect(bandpass);
      safeDisconnect(analyser);
      closeContextIfIdle();
    }
  };

  const attachMic = (stream: MediaStream | null) => {
    detachMic();
    if (!stream || typeof window === "undefined") return;

    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;

    try {
      const audioCtx = ensureAudioContext();
      if (!audioCtx) return;

      source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.25;
      source.connect(analyser);

      micBranch = {
        source,
        analyser,
        buffer: new Uint8Array(analyser.fftSize),
        peakRms: 0,
      };
      lastMicLevel = 0;

      bindVisibilityListener();
      syncScheduler();
    } catch {
      safeDisconnect(source);
      safeDisconnect(analyser);
      closeContextIfIdle();
    }
  };

  const setSystemEnabled = (enabled: boolean) => {
    if (!enabled) {
      lastSystemLevel = 0;
      localSpeaking = false;
      lastSpeechMs = 0;
      store.setSystemLevel(0);
      onSpeakingChange(false);
    }
  };

  const consumeChannelPeakRms = (channel: AudioChannel): number | null => {
    if (!ctx || ctx.state !== "running") return null;
    const branch = channel === "system" ? systemBranch : micBranch;
    if (!branch) return null;
    const currentRms = computeAnalyserRms(branch.analyser, branch.buffer);
    const peak = Math.max(branch.peakRms, currentRms);
    branch.peakRms = 0;
    return peak;
  };

  const stopAll = () => {
    detachSystem();
    detachMic();
  };

  return {
    attachSystem,
    detachSystem,
    attachMic,
    detachMic,
    setSystemEnabled,
    consumeChannelPeakRms,
    stopAll,
  };
}
