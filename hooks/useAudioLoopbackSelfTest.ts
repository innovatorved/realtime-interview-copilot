"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { scrubSecrets } from "@/lib/api-errors";
import {
  computeRmsFromTimeDomain,
  PREFLIGHT_SELF_TEST_DURATION_MS,
  PREFLIGHT_SILENCE_WARNING_MS,
  PREFLIGHT_SPEECH_THRESHOLD,
  rmsToDbLabel,
  rmsToDisplayLevel,
} from "@/lib/preflight";

export type SelfTestStatus =
  | "idle"
  | "running"
  | "passed"
  | "warning"
  | "error";

export interface AudioLoopbackSelfTestState {
  status: SelfTestStatus;
  level: number;
  peakLevel: number;
  dbLabel: string;
  secondsLeft: number;
  audioDetected: boolean;
  silentWarning: boolean;
  errorMessage: string | null;
}

const INITIAL_STATE: AudioLoopbackSelfTestState = {
  status: "idle",
  level: 0,
  peakLevel: 0,
  dbLabel: "0.0 dB",
  secondsLeft: Math.ceil(PREFLIGHT_SELF_TEST_DURATION_MS / 1000),
  audioDetected: false,
  silentWarning: false,
  errorMessage: null,
};

export function useAudioLoopbackSelfTest() {
  const [state, setState] = useState<AudioLoopbackSelfTestState>(INITIAL_STATE);
  const cleanupRef = useRef<(() => void) | null>(null);
  const runIdRef = useRef(0);

  const releaseResources = useCallback(() => {
    if (cleanupRef.current) {
      cleanupRef.current();
      cleanupRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    runIdRef.current += 1;
    releaseResources();
    setState((prev) =>
      prev.status === "running"
        ? {
            ...prev,
            status: prev.audioDetected
              ? "passed"
              : prev.silentWarning
                ? "warning"
                : "idle",
            level: 0,
          }
        : prev,
    );
  }, [releaseResources]);

  const reset = useCallback(() => {
    runIdRef.current += 1;
    releaseResources();
    setState(INITIAL_STATE);
  }, [releaseResources]);

  useEffect(() => {
    return () => {
      runIdRef.current += 1;
      releaseResources();
    };
  }, [releaseResources]);

  const start = useCallback(async () => {
    const runId = ++runIdRef.current;
    releaseResources();

    setState({
      status: "running",
      level: 0,
      peakLevel: 0,
      dbLabel: "0.0 dB",
      secondsLeft: Math.ceil(PREFLIGHT_SELF_TEST_DURATION_MS / 1000),
      audioDetected: false,
      silentWarning: false,
      errorMessage: null,
    });

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getDisplayMedia
    ) {
      setState({
        ...INITIAL_STATE,
        status: "error",
        silentWarning: true,
        errorMessage:
          "System audio capture is not supported in this environment.",
      });
      return;
    }

    let media: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let bandpass: BiquadFilterNode | null = null;
    let analyser: AnalyserNode | null = null;
    let sampleTimer: ReturnType<typeof setInterval> | null = null;
    let finishTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (sampleTimer !== null) {
        clearInterval(sampleTimer);
        sampleTimer = null;
      }
      if (finishTimer !== null) {
        clearTimeout(finishTimer);
        finishTimer = null;
      }
      try {
        source?.disconnect();
      } catch {
        /* ignore */
      }
      try {
        bandpass?.disconnect();
      } catch {
        /* ignore */
      }
      try {
        analyser?.disconnect();
      } catch {
        /* ignore */
      }
      source = null;
      bandpass = null;
      analyser = null;
      if (ctx) {
        ctx.close().catch(() => {
          /* ignore */
        });
        ctx = null;
      }
      if (media) {
        media.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            /* ignore */
          }
        });
        media = null;
      }
    };

    cleanupRef.current = cleanup;

    try {
      media = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });

      if (runId !== runIdRef.current) {
        cleanup();
        return;
      }

      media.getVideoTracks().forEach((track) => track.stop());
      const audioTracks = media.getAudioTracks();
      if (audioTracks.length === 0) {
        cleanup();
        cleanupRef.current = null;
        setState({
          ...INITIAL_STATE,
          status: "warning",
          silentWarning: true,
          errorMessage: "No system audio track available.",
        });
        return;
      }

      const AudioCtxCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtxCtor) {
        cleanup();
        cleanupRef.current = null;
        setState({
          ...INITIAL_STATE,
          status: "error",
          silentWarning: true,
          errorMessage: "WebAudio is unavailable in this environment.",
        });
        return;
      }

      ctx = new AudioCtxCtor();
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {
          /* best-effort */
        });
      }

      if (runId !== runIdRef.current) {
        cleanup();
        return;
      }

      source = ctx.createMediaStreamSource(media);
      bandpass = ctx.createBiquadFilter();
      bandpass.type = "bandpass";
      bandpass.frequency.value = 1100;
      bandpass.Q.value = 0.7;

      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.25;

      source.connect(bandpass);
      bandpass.connect(analyser);

      const buffer = new Uint8Array(analyser.fftSize);
      const startedAt = Date.now();
      let lastSpeechAt = startedAt;
      let detected = false;
      let peak = 0;

      const onTrackEnded = () => {
        if (runId !== runIdRef.current) return;
        cleanup();
        cleanupRef.current = null;
        setState((prev) => ({
          ...prev,
          status: detected ? "passed" : "warning",
          level: 0,
          silentWarning: !detected,
          errorMessage: detected ? null : "Audio capture stream ended early.",
        }));
      };
      for (const track of audioTracks) {
        track.addEventListener("ended", onTrackEnded, { once: true });
      }

      sampleTimer = setInterval(() => {
        if (runId !== runIdRef.current || !analyser) return;
        analyser.getByteTimeDomainData(buffer);
        const rms = computeRmsFromTimeDomain(buffer);
        const display = rmsToDisplayLevel(rms);
        const now = Date.now();
        const elapsed = now - startedAt;
        const remainingSec = Math.max(
          0,
          Math.ceil((PREFLIGHT_SELF_TEST_DURATION_MS - elapsed) / 1000),
        );

        if (display > peak) peak = display;
        if (display >= PREFLIGHT_SPEECH_THRESHOLD) {
          detected = true;
          lastSpeechAt = now;
        }

        const silentForMs = now - lastSpeechAt;
        const silentWarning =
          !detected && silentForMs >= PREFLIGHT_SILENCE_WARNING_MS;

        setState({
          status: "running",
          level: display,
          peakLevel: peak,
          dbLabel: rmsToDbLabel(rms),
          secondsLeft: remainingSec,
          audioDetected: detected,
          silentWarning,
          errorMessage: null,
        });
      }, 60);

      finishTimer = setTimeout(() => {
        if (runId !== runIdRef.current) return;
        cleanup();
        cleanupRef.current = null;
        setState((prev) => ({
          ...prev,
          status: detected ? "passed" : "warning",
          level: 0,
          peakLevel: peak,
          secondsLeft: 0,
          audioDetected: detected,
          silentWarning: !detected,
          errorMessage: null,
        }));
      }, PREFLIGHT_SELF_TEST_DURATION_MS);
    } catch (err) {
      cleanup();
      cleanupRef.current = null;
      if (runId !== runIdRef.current) return;
      const msg = scrubSecrets(
        err instanceof Error ? err.message : String(err),
      );
      setState({
        ...INITIAL_STATE,
        status: "warning",
        silentWarning: true,
        errorMessage: msg || "Could not capture system audio.",
      });
    }
  }, [releaseResources]);

  return {
    ...state,
    start,
    stop,
    reset,
  };
}
