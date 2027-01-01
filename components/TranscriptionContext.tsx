"use client";

/**
 * Owns the live dual-channel STT session, native WebAudio speech-bandpass
 * VAD/level meters for system (Interviewer) and mic (Me) channels, channel
 * toggle shortcuts, and answer-cursor tracking for the entire app.
 */

import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAppBackdrop } from "@/components/AppBackdropContext";
import { useClientReady } from "@/hooks/useClientReady";
import { scrubSecrets } from "@/lib/api-errors";
import { isEditableTarget } from "@/lib/browser-utils";
import {
  type DeepgramSessionHandle,
  type MicChannelStatus,
  type SessionState,
  startDeepgramSession,
} from "@/lib/transcription/deepgramSession";
import {
  buildSegmentIndexMap,
  combineSegments,
  countActiveInterimSegments,
  EMPTY_INTERIM_SEGMENTS,
  getActiveInterimSegments,
  type InterimSegmentsMap,
  joinTranscriptText,
  resolveInterimChannel,
  upsertFinalizedSegment,
} from "@/lib/transcription/segmentMerger";
import { isInterviewerSegment } from "@/lib/transcription/speakerRoles";
import {
  clearPersistedSegments,
  createDeferredPersistScheduler,
  type DeferredPersistScheduler,
  loadPersistedSegments,
  loadPersistedSegmentsAsync,
  persistSegments,
} from "@/lib/transcription/transcript-persistence";
import type { TranscriptionSegment } from "@/lib/types";

export interface TranscriptionActionsContextValue {
  toggleSystemChannel: () => void;
  toggleMicChannel: () => Promise<void>;
  markAnsweredUpTo: (segmentCount?: number) => void;
  startSession: () => Promise<void>;
  stopSession: () => void;
  clearTranscription: () => void;
  restoreSegments: (
    segments: TranscriptionSegment[],
    options?: {
      answerCursorIndex?: number;
      hasRestoredTranscript?: boolean;
    },
  ) => void;
  dismissError: () => void;
  /** Read-at-submit access to the transcript without subscribing to
   *  per-interim updates (submit callbacks stay referentially stable). */
  getTranscribedText: () => string;
  /** Read-at-submit access to raw transcription segments without subscribing
   *  to per-interim updates. */
  getTranscriptionSegments: () => TranscriptionSegment[];
}

export interface TranscriptionSessionContextValue {
  sessionState: SessionState;
  errorMessage: string | null;
  isElectron: boolean | null;
  isClientReady: boolean;
  isActive: boolean;
  isBusy: boolean;
  isReconnecting: boolean;
  systemEnabled: boolean;
  micEnabled: boolean;
  micStatus: MicChannelStatus;
  micError: string | null;
}

export interface TranscriptionSpeakingContextValue {
  isSpeaking: boolean;
}

export interface TranscriptionDataContextValue {
  /** Immutable finalized transcript segments (append/update only on final STT events). */
  finalizedSegments: TranscriptionSegment[];
  /** Bounded per-channel (`"system" | "mic"`) live interim segments. */
  interimSegments: InterimSegmentsMap;
  /** Finalized transcript text accumulated across finalized STT events. */
  finalizedText: string;
  /** Live interim caption text for the system (Interviewer) channel. */
  interimSystemText: string;
  /** Combined finalized + interim system text (lazily computed on property read). */
  transcribedText: string;
  /** Combined finalized + active interim segments (lazily computed on property read). */
  transcriptionSegments: TranscriptionSegment[];
  utteranceSeq: number;
  answerCursorIndex: number;
  /** True when the last transcript was restored from local storage. */
  hasRestoredTranscript: boolean;
}

export type TranscriptionContextValue = TranscriptionActionsContextValue &
  TranscriptionSessionContextValue &
  TranscriptionSpeakingContextValue &
  TranscriptionDataContextValue;

const TranscriptionActionsContext =
  createContext<TranscriptionActionsContextValue | null>(null);
const TranscriptionSessionContext =
  createContext<TranscriptionSessionContextValue | null>(null);
const TranscriptionSpeakingContext =
  createContext<TranscriptionSpeakingContextValue | null>(null);
const TranscriptionDataContext =
  createContext<TranscriptionDataContextValue | null>(null);
const AudioLevelContext = createContext<number>(0);
const MicAudioLevelContext = createContext<number>(0);

const SPEECH_THRESHOLD = 0.045;
const SILENCE_HANGOVER_MS = 900;
const UTTERANCE_DEBOUNCE_MS = 650;

export function TranscriptionProvider({ children }: { children: ReactNode }) {
  const isClientReady = useClientReady();
  const { isElectron } = useAppBackdrop();

  const [sessionState, setSessionState] = useState<SessionState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [finalizedText, setFinalizedText] = useState<string>("");
  const [interimSystemText, setInterimSystemText] = useState<string>("");
  const [finalizedSegments, setFinalizedSegments] = useState<
    TranscriptionSegment[]
  >([]);
  const [interimSegments, setInterimSegments] = useState<InterimSegmentsMap>(
    EMPTY_INTERIM_SEGMENTS,
  );
  const [hasRestoredTranscript, setHasRestoredTranscript] = useState(false);

  const [audioLevel, setAudioLevel] = useState(0);
  const [micAudioLevel, setMicAudioLevel] = useState(0);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [systemEnabled, setSystemEnabled] = useState(true);
  const [micEnabled, setMicEnabled] = useState(true);
  const [micStatus, setMicStatus] = useState<MicChannelStatus>("off");
  const [micError, setMicError] = useState<string | null>(null);
  const [utteranceSeq, setUtteranceSeq] = useState(0);
  const [answerCursorIndex, setAnswerCursorIndex] = useState(0);

  const finalizedTextRef = useRef<string>("");
  finalizedTextRef.current = finalizedText;
  const interimSystemTextRef = useRef<string>("");
  interimSystemTextRef.current = interimSystemText;
  const getTranscribedText = useCallback(
    () =>
      joinTranscriptText(
        finalizedTextRef.current,
        interimSystemTextRef.current,
      ),
    [],
  );

  const finalizedSegmentsRef =
    useRef<TranscriptionSegment[]>(finalizedSegments);
  finalizedSegmentsRef.current = finalizedSegments;
  const interimSegmentsRef = useRef<InterimSegmentsMap>(interimSegments);
  interimSegmentsRef.current = interimSegments;
  const finalizedIndexByIdRef = useRef<Map<string, number>>(new Map());
  const getTranscriptionSegments = useCallback(
    () =>
      combineSegments(finalizedSegmentsRef.current, interimSegmentsRef.current),
    [],
  );
  const answerCursorIndexRef = useRef(answerCursorIndex);
  answerCursorIndexRef.current = answerCursorIndex;

  const systemEnabledRef = useRef(systemEnabled);
  systemEnabledRef.current = systemEnabled;
  const micEnabledRef = useRef(micEnabled);
  micEnabledRef.current = micEnabled;
  const micStatusRef = useRef(micStatus);
  micStatusRef.current = micStatus;

  const sessionHandleRef = useRef<DeepgramSessionHandle | null>(null);
  const segmentCounterRef = useRef<number>(0);
  const sessionIdRef = useRef<number>(0);
  const clearedOrStartedRef = useRef(false);

  const lastSignaledSigRef = useRef<string>("");
  const lastUtteranceBumpAtRef = useRef<number>(0);

  const persistSchedulerRef = useRef<DeferredPersistScheduler | null>(null);
  if (persistSchedulerRef.current === null) {
    persistSchedulerRef.current = createDeferredPersistScheduler(() => {
      persistSegments(finalizedSegmentsRef.current);
    });
  }

  const flushTranscriptPersist = useCallback(() => {
    persistSchedulerRef.current?.flushNow();
  }, []);

  // Native WebAudio bandpass + RMS analyser handles.
  const audioMonitorCleanupRef = useRef<(() => void) | null>(null);
  const micMonitorCleanupRef = useRef<(() => void) | null>(null);

  const stopAudioMonitor = useCallback(() => {
    if (audioMonitorCleanupRef.current) {
      audioMonitorCleanupRef.current();
      audioMonitorCleanupRef.current = null;
    }
    setAudioLevel(0);
    setIsSpeaking(false);
  }, []);

  const stopMicAudioMonitor = useCallback(() => {
    if (micMonitorCleanupRef.current) {
      micMonitorCleanupRef.current();
      micMonitorCleanupRef.current = null;
    }
    setMicAudioLevel(0);
  }, []);

  const bumpUtteranceSeqIfPending = useCallback(() => {
    const finalized = finalizedSegmentsRef.current;
    const activeInterims = getActiveInterimSegments(interimSegmentsRef.current);
    const totalLen = finalized.length + activeInterims.length;
    const cursor = Math.max(
      0,
      Math.min(answerCursorIndexRef.current, totalLen),
    );
    if (totalLen <= cursor) return;

    let lastInterviewerSeg: TranscriptionSegment | null = null;
    for (
      let i = activeInterims.length - 1;
      i >= 0 && finalized.length + i >= cursor;
      i--
    ) {
      if (
        isInterviewerSegment(activeInterims[i]) &&
        activeInterims[i].text.trim()
      ) {
        lastInterviewerSeg = activeInterims[i];
        break;
      }
    }
    if (!lastInterviewerSeg) {
      for (let i = finalized.length - 1; i >= cursor; i--) {
        if (isInterviewerSegment(finalized[i]) && finalized[i].text.trim()) {
          lastInterviewerSeg = finalized[i];
          break;
        }
      }
    }
    if (!lastInterviewerSeg) return;

    const sig = `${totalLen}:${lastInterviewerSeg.id}:${lastInterviewerSeg.text.trim()}`;
    if (sig === lastSignaledSigRef.current) return;

    const now = Date.now();
    if (now - lastUtteranceBumpAtRef.current < UTTERANCE_DEBOUNCE_MS) return;

    lastSignaledSigRef.current = sig;
    lastUtteranceBumpAtRef.current = now;
    setUtteranceSeq((n) => n + 1);
  }, []);

  const startAudioMonitor = useCallback(
    (stream: MediaStream | null) => {
      stopAudioMonitor();
      if (!stream || typeof window === "undefined") return;

      const AudioCtxCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtxCtor) return;

      let ctx: AudioContext | null = null;
      let source: MediaStreamAudioSourceNode | null = null;
      let bandpass: BiquadFilterNode | null = null;
      let analyser: AnalyserNode | null = null;
      let timer: ReturnType<typeof setInterval> | null = null;

      try {
        ctx = new AudioCtxCtor();
        if (ctx.state === "suspended") {
          ctx.resume().catch(() => {
            /* best-effort */
          });
        }

        source = ctx.createMediaStreamSource(stream);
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
        let lastLevel = 0;
        let localSpeaking = false;
        let lastSpeechMs = 0;

        timer = setInterval(() => {
          if (!analyser) return;
          if (!systemEnabledRef.current) {
            if (lastLevel !== 0) {
              lastLevel = 0;
              setAudioLevel(0);
            }
            if (localSpeaking) {
              localSpeaking = false;
              setIsSpeaking(false);
            }
            return;
          }
          analyser.getByteTimeDomainData(buffer);
          let sumSq = 0;
          for (let i = 0; i < buffer.length; i++) {
            const v = (buffer[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / buffer.length);
          const display = Math.min(1, rms * 4.5);

          if (
            Math.abs(display - lastLevel) >= 0.02 ||
            (display === 0 && lastLevel !== 0)
          ) {
            lastLevel = display;
            setAudioLevel(display);
          }

          const now = Date.now();
          if (display >= SPEECH_THRESHOLD) {
            lastSpeechMs = now;
            if (!localSpeaking) {
              localSpeaking = true;
              setIsSpeaking(true);
            }
          } else if (
            localSpeaking &&
            now - lastSpeechMs >= SILENCE_HANGOVER_MS
          ) {
            localSpeaking = false;
            setIsSpeaking(false);
            bumpUtteranceSeqIfPending();
          }
        }, 60);

        audioMonitorCleanupRef.current = () => {
          if (timer !== null) {
            clearInterval(timer);
            timer = null;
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
          analyser = null;
          if (ctx) {
            ctx.close().catch(() => {
              /* ignore */
            });
            ctx = null;
          }
        };
      } catch {
        if (timer !== null) clearInterval(timer);
        if (ctx) {
          ctx.close().catch(() => {
            /* ignore */
          });
        }
      }
    },
    [bumpUtteranceSeqIfPending, stopAudioMonitor],
  );

  const startMicAudioMonitor = useCallback(
    (stream: MediaStream | null) => {
      stopMicAudioMonitor();
      if (!stream || typeof window === "undefined") return;

      const AudioCtxCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtxCtor) return;

      let ctx: AudioContext | null = null;
      let source: MediaStreamAudioSourceNode | null = null;
      let analyser: AnalyserNode | null = null;
      let timer: ReturnType<typeof setInterval> | null = null;

      try {
        ctx = new AudioCtxCtor();
        if (ctx.state === "suspended") {
          ctx.resume().catch(() => {
            /* best-effort */
          });
        }

        source = ctx.createMediaStreamSource(stream);
        analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.25;
        source.connect(analyser);

        const buffer = new Uint8Array(analyser.fftSize);
        let lastLevel = 0;

        timer = setInterval(() => {
          if (!analyser) return;
          analyser.getByteTimeDomainData(buffer);
          let sumSq = 0;
          for (let i = 0; i < buffer.length; i++) {
            const v = (buffer[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / buffer.length);
          const display = Math.min(1, rms * 4.5);

          if (
            Math.abs(display - lastLevel) >= 0.02 ||
            (display === 0 && lastLevel !== 0)
          ) {
            lastLevel = display;
            setMicAudioLevel(display);
          }
        }, 60);

        micMonitorCleanupRef.current = () => {
          if (timer !== null) {
            clearInterval(timer);
            timer = null;
          }
          try {
            source?.disconnect();
          } catch {
            /* ignore */
          }
          try {
            analyser?.disconnect();
          } catch {
            /* ignore */
          }
          analyser = null;
          if (ctx) {
            ctx.close().catch(() => {
              /* ignore */
            });
            ctx = null;
          }
        };
      } catch {
        if (timer !== null) clearInterval(timer);
        if (ctx) {
          ctx.close().catch(() => {
            /* ignore */
          });
        }
      }
    },
    [stopMicAudioMonitor],
  );

  const stopHandle = useCallback(() => {
    stopAudioMonitor();
    stopMicAudioMonitor();
    if (sessionHandleRef.current) {
      sessionHandleRef.current.stop();
      sessionHandleRef.current = null;
    }
    setMicStatus("off");
    setMicError(null);
  }, [stopAudioMonitor, stopMicAudioMonitor]);

  const toggleSystemChannel = useCallback(() => {
    const next = !systemEnabledRef.current;
    systemEnabledRef.current = next;
    setSystemEnabled(next);
    sessionHandleRef.current?.setSystemEnabled(next);
    if (!next) {
      setAudioLevel(0);
      setIsSpeaking(false);
    }
  }, []);

  const toggleMicChannel = useCallback(async () => {
    const currentStatus = micStatusRef.current;
    const shouldRetryBlocked =
      micEnabledRef.current &&
      (currentStatus === "denied" || currentStatus === "unavailable");

    const next = shouldRetryBlocked ? true : !micEnabledRef.current;
    micEnabledRef.current = next;
    setMicEnabled(next);
    if (!next) {
      setMicError(null);
      if (sessionHandleRef.current) {
        setMicStatus("muted");
      }
    }
    if (sessionHandleRef.current) {
      await sessionHandleRef.current.setMicEnabled(next);
    }
  }, []);

  const markAnsweredUpTo = useCallback((segmentCount?: number) => {
    const len =
      finalizedSegmentsRef.current.length +
      countActiveInterimSegments(interimSegmentsRef.current);
    const target = typeof segmentCount === "number" ? segmentCount : len;
    const clamped = Math.max(0, Math.min(target, len));
    setAnswerCursorIndex((prev) => {
      const next = Math.max(prev, clamped);
      answerCursorIndexRef.current = next;
      return next;
    });
  }, []);

  const startSession = useCallback(async () => {
    clearedOrStartedRef.current = true;
    stopHandle();
    const thisSession = ++sessionIdRef.current;
    setErrorMessage(null);
    setMicError(null);

    const handle = await startDeepgramSession({
      isElectron: !!isElectron,
      initialText: finalizedTextRef.current,
      initialSystemEnabled: systemEnabledRef.current,
      initialMicEnabled: micEnabledRef.current,
      nextSegmentId: () => `segment-${segmentCounterRef.current++}`,
      onState: (s) => {
        if (sessionIdRef.current !== thisSession) return;
        setSessionState(s);
      },
      onError: (msg) => {
        if (sessionIdRef.current !== thisSession) return;
        setErrorMessage(scrubSecrets(msg));
      },
      onTranscribedText: (updater) => {
        if (sessionIdRef.current !== thisSession) return;
        setFinalizedText((prev) => {
          const next = updater(prev);
          finalizedTextRef.current = next;
          return next;
        });
      },
      onInterimText: (text) => {
        if (sessionIdRef.current !== thisSession) return;
        interimSystemTextRef.current = text;
        setInterimSystemText(text);
      },
      onSegment: (segment) => {
        if (sessionIdRef.current !== thisSession) return;
        const channel = resolveInterimChannel(segment);
        if (segment.isFinal === false) {
          setInterimSegments((prev) => {
            const next: InterimSegmentsMap = { ...prev, [channel]: segment };
            interimSegmentsRef.current = next;
            return next;
          });
          if (channel === "system") {
            const trimmed = segment.text.trim();
            if (interimSystemTextRef.current !== trimmed) {
              interimSystemTextRef.current = trimmed;
              setInterimSystemText(trimmed);
            }
          }
          return;
        }

        if (interimSegmentsRef.current[channel] !== null) {
          setInterimSegments((prev) => {
            if (prev[channel] === null) return prev;
            const next: InterimSegmentsMap = { ...prev, [channel]: null };
            interimSegmentsRef.current = next;
            return next;
          });
        }
        if (channel === "system" && interimSystemTextRef.current !== "") {
          interimSystemTextRef.current = "";
          setInterimSystemText("");
        }

        setFinalizedSegments((prev) => {
          const next = upsertFinalizedSegment(
            prev,
            finalizedIndexByIdRef.current,
            segment,
          );
          finalizedSegmentsRef.current = next;
          return next;
        });
        if (clearedOrStartedRef.current) {
          persistSchedulerRef.current?.markDirtyAndSchedule();
        }
      },
      onSpeechActivity: (speaking) => {
        if (sessionIdRef.current !== thisSession) return;
        setIsSpeaking(speaking);
      },
      onUtteranceEnd: () => {
        if (sessionIdRef.current !== thisSession) return;
        bumpUtteranceSeqIfPending();
      },
      onMediaStream: (stream) => {
        if (sessionIdRef.current !== thisSession) return;
        startAudioMonitor(stream);
      },
      onMicMediaStream: (stream) => {
        if (sessionIdRef.current !== thisSession) return;
        startMicAudioMonitor(stream);
      },
      onMicStatus: (status, message) => {
        if (sessionIdRef.current !== thisSession) return;
        setMicStatus(status);
        setMicError(message ? scrubSecrets(message) : null);
      },
    });

    if (sessionIdRef.current !== thisSession) {
      handle.stop();
      return;
    }
    sessionHandleRef.current = handle;
  }, [
    bumpUtteranceSeqIfPending,
    isElectron,
    startAudioMonitor,
    startMicAudioMonitor,
    stopHandle,
  ]);

  // Dual-channel toggle shortcuts: Ctrl/Cmd + Shift + S (System · Interviewer)
  // and Ctrl/Cmd + Shift + M (Mic · Me).
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        toggleSystemChannel();
      } else if (key === "m") {
        e.preventDefault();
        void toggleMicChannel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (
        typeof window !== "undefined" &&
        typeof window.removeEventListener === "function"
      ) {
        window.removeEventListener("keydown", onKeyDown);
      }
    };
  }, [toggleMicChannel, toggleSystemChannel]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushTranscriptPersist();
      }
    };
    const handlePageHide = () => {
      flushTranscriptPersist();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [flushTranscriptPersist]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleUnloadFlush = () => {
      flushTranscriptPersist();
    };
    window.addEventListener("pagehide", handleUnloadFlush);
    window.addEventListener("beforeunload", handleUnloadFlush);
    return () => {
      window.removeEventListener("pagehide", handleUnloadFlush);
      window.removeEventListener("beforeunload", handleUnloadFlush);
    };
  }, [flushTranscriptPersist]);

  const stopSession = useCallback(() => {
    sessionIdRef.current++;
    stopHandle();
    flushTranscriptPersist();
    setSessionState("idle");
    trackAnalyticsEvent("recording_stopped", {
      platform: isElectron ? "electron" : "browser",
    });
  }, [stopHandle, isElectron, flushTranscriptPersist]);

  const clearTranscription = useCallback(() => {
    clearedOrStartedRef.current = true;
    persistSchedulerRef.current?.cancel();
    lastSignaledSigRef.current = "";
    sessionHandleRef.current?.resetText();
    finalizedTextRef.current = "";
    interimSystemTextRef.current = "";
    finalizedSegmentsRef.current = [];
    interimSegmentsRef.current = EMPTY_INTERIM_SEGMENTS;
    finalizedIndexByIdRef.current.clear();
    setFinalizedText("");
    setInterimSystemText("");
    setFinalizedSegments([]);
    setInterimSegments(EMPTY_INTERIM_SEGMENTS);
    setAnswerCursorIndex(0);
    answerCursorIndexRef.current = 0;
    setHasRestoredTranscript(false);
    clearPersistedSegments();
  }, []);

  const restoreSegments = useCallback(
    (
      segments: TranscriptionSegment[],
      options?: {
        answerCursorIndex?: number;
        hasRestoredTranscript?: boolean;
      },
    ) => {
      clearedOrStartedRef.current = true;
      persistSchedulerRef.current?.cancel();
      lastSignaledSigRef.current = "";
      sessionHandleRef.current?.resetText();
      const finalized: TranscriptionSegment[] = [];
      const interim: InterimSegmentsMap = { system: null, mic: null };
      for (const s of segments) {
        const clonedSeg: TranscriptionSegment = {
          ...s,
          words: Array.isArray(s.words) ? s.words.map((w) => ({ ...w })) : [],
        };
        if (clonedSeg.isFinal === false) {
          interim[resolveInterimChannel(clonedSeg)] = clonedSeg;
        } else {
          finalized.push(clonedSeg);
        }
      }
      const joinedFinalText = finalized
        .map((s) => s.text.trim())
        .filter(Boolean)
        .join(" ");
      const restoredInterimSystemText = interim.system?.text.trim() ?? "";
      const totalLen = finalized.length + countActiveInterimSegments(interim);
      const cursor =
        typeof options?.answerCursorIndex === "number"
          ? Math.max(0, Math.min(options.answerCursorIndex, totalLen))
          : 0;
      const nextInterim =
        interim.system || interim.mic ? interim : EMPTY_INTERIM_SEGMENTS;
      finalizedIndexByIdRef.current = buildSegmentIndexMap(finalized);
      finalizedSegmentsRef.current = finalized;
      interimSegmentsRef.current = nextInterim;
      finalizedTextRef.current = joinedFinalText;
      interimSystemTextRef.current = restoredInterimSystemText;
      answerCursorIndexRef.current = cursor;
      setFinalizedSegments(finalized);
      setInterimSegments(nextInterim);
      setFinalizedText(joinedFinalText);
      setInterimSystemText(restoredInterimSystemText);
      setAnswerCursorIndex(cursor);
      setHasRestoredTranscript(options?.hasRestoredTranscript ?? false);
      if (totalLen > 0) {
        persistSegments(finalized);
      } else {
        clearPersistedSegments();
      }
    },
    [],
  );

  const dismissError = useCallback(() => setErrorMessage(null), []);

  // Hydrate synchronously from localStorage tail, then merge larger IndexedDB history if available.
  useEffect(() => {
    const saved = loadPersistedSegments();
    if (saved.length > 0) {
      const joined = saved
        .map((s) => s.text.trim())
        .filter(Boolean)
        .join(" ");
      finalizedIndexByIdRef.current = buildSegmentIndexMap(saved);
      finalizedSegmentsRef.current = saved;
      finalizedTextRef.current = joined;
      setFinalizedSegments(saved);
      setFinalizedText(joined);
      setHasRestoredTranscript(true);
    }

    void loadPersistedSegmentsAsync().then((idbSaved) => {
      if (clearedOrStartedRef.current) return;
      if (idbSaved.length > saved.length) {
        const joined = idbSaved
          .map((s) => s.text.trim())
          .filter(Boolean)
          .join(" ");
        finalizedIndexByIdRef.current = buildSegmentIndexMap(idbSaved);
        finalizedSegmentsRef.current = idbSaved;
        finalizedTextRef.current = joined;
        setFinalizedSegments(idbSaved);
        setFinalizedText(joined);
        setHasRestoredTranscript(true);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- invalidate in-flight async on unmount
      sessionIdRef.current++;
      flushTranscriptPersist();
      stopHandle();
    };
  }, [flushTranscriptPersist, stopHandle]);

  const isActive = sessionState !== "idle";
  const isReconnecting = sessionState === "reconnecting";
  const isBusy =
    sessionState === "fetching-key" ||
    sessionState === "connecting" ||
    isReconnecting;

  const actionsValue = useMemo<TranscriptionActionsContextValue>(
    () => ({
      toggleSystemChannel,
      toggleMicChannel,
      markAnsweredUpTo,
      startSession,
      stopSession,
      clearTranscription,
      restoreSegments,
      dismissError,
      getTranscribedText,
      getTranscriptionSegments,
    }),
    [
      toggleSystemChannel,
      toggleMicChannel,
      markAnsweredUpTo,
      startSession,
      stopSession,
      clearTranscription,
      restoreSegments,
      dismissError,
      getTranscribedText,
      getTranscriptionSegments,
    ],
  );

  const sessionValue = useMemo<TranscriptionSessionContextValue>(
    () => ({
      sessionState,
      errorMessage,
      isElectron,
      isClientReady,
      isActive,
      isBusy,
      isReconnecting,
      systemEnabled,
      micEnabled,
      micStatus,
      micError,
    }),
    [
      sessionState,
      errorMessage,
      isElectron,
      isClientReady,
      isActive,
      isBusy,
      isReconnecting,
      systemEnabled,
      micEnabled,
      micStatus,
      micError,
    ],
  );

  const speakingValue = useMemo<TranscriptionSpeakingContextValue>(
    () => ({ isSpeaking }),
    [isSpeaking],
  );

  const dataValue = useMemo<TranscriptionDataContextValue>(() => {
    let cachedCombinedText: string | null = null;
    let cachedCombinedSegments: TranscriptionSegment[] | null = null;
    return {
      finalizedSegments,
      interimSegments,
      finalizedText,
      interimSystemText,
      utteranceSeq,
      answerCursorIndex,
      hasRestoredTranscript,
      get transcribedText(): string {
        if (cachedCombinedText === null) {
          cachedCombinedText = joinTranscriptText(
            finalizedText,
            interimSystemText,
          );
        }
        return cachedCombinedText;
      },
      get transcriptionSegments(): TranscriptionSegment[] {
        if (cachedCombinedSegments === null) {
          cachedCombinedSegments = combineSegments(
            finalizedSegments,
            interimSegments,
          );
        }
        return cachedCombinedSegments;
      },
    };
  }, [
    finalizedSegments,
    interimSegments,
    finalizedText,
    interimSystemText,
    utteranceSeq,
    answerCursorIndex,
    hasRestoredTranscript,
  ]);

  return (
    <TranscriptionActionsContext.Provider value={actionsValue}>
      <TranscriptionSessionContext.Provider value={sessionValue}>
        <TranscriptionSpeakingContext.Provider value={speakingValue}>
          <TranscriptionDataContext.Provider value={dataValue}>
            <AudioLevelContext.Provider value={audioLevel}>
              <MicAudioLevelContext.Provider value={micAudioLevel}>
                {children}
              </MicAudioLevelContext.Provider>
            </AudioLevelContext.Provider>
          </TranscriptionDataContext.Provider>
        </TranscriptionSpeakingContext.Provider>
      </TranscriptionSessionContext.Provider>
    </TranscriptionActionsContext.Provider>
  );
}

export function useAudioLevel(): number {
  return useContext(AudioLevelContext);
}

export function useMicAudioLevel(): number {
  return useContext(MicAudioLevelContext);
}

export function useTranscriptionActions(): TranscriptionActionsContextValue {
  const ctx = useContext(TranscriptionActionsContext);
  if (!ctx) {
    throw new Error(
      "useTranscriptionActions must be used within a TranscriptionProvider",
    );
  }
  return ctx;
}

export function useTranscriptionSession(): TranscriptionSessionContextValue {
  const ctx = useContext(TranscriptionSessionContext);
  if (!ctx) {
    throw new Error(
      "useTranscriptionSession must be used within a TranscriptionProvider",
    );
  }
  return ctx;
}

export function useTranscriptionSpeaking(): TranscriptionSpeakingContextValue {
  const ctx = useContext(TranscriptionSpeakingContext);
  if (!ctx) {
    throw new Error(
      "useTranscriptionSpeaking must be used within a TranscriptionProvider",
    );
  }
  return ctx;
}

export function useTranscriptionData(): TranscriptionDataContextValue {
  const ctx = useContext(TranscriptionDataContext);
  if (!ctx) {
    throw new Error(
      "useTranscriptionData must be used within a TranscriptionProvider",
    );
  }
  return ctx;
}

export function useTranscription(): TranscriptionContextValue {
  const actions = useTranscriptionActions();
  const session = useTranscriptionSession();
  const speaking = useTranscriptionSpeaking();
  const data = useTranscriptionData();
  return useMemo(
    () => ({
      ...data,
      ...session,
      ...speaking,
      ...actions,
    }),
    [data, session, speaking, actions],
  );
}
