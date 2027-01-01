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
  useSyncExternalStore,
} from "react";
import { useAppBackdrop } from "@/components/AppBackdropContext";
import { useOptionalInterviewContext } from "@/components/InterviewContextProvider";
import { useActiveShortcuts } from "@/hooks/useActiveShortcuts";
import { useClientReady } from "@/hooks/useClientReady";
import { scrubSecrets } from "@/lib/api-errors";
import { isEditableTarget } from "@/lib/browser-utils";
import {
  loadSelectedMicDeviceId,
  normalizeMicDeviceId,
  saveSelectedMicDeviceId,
} from "@/lib/transcription/audioDevices";
import {
  type AudioLevelStore,
  createAudioLevelStore,
  createSharedAudioMonitor,
  DEFAULT_AUDIO_LEVEL_STORE,
  type SharedAudioMonitor,
} from "@/lib/transcription/audioMonitor";
import {
  type AudioRecoveryInfo,
  type DeepgramSessionHandle,
  type MicChannelStatus,
  type SessionState,
  startDeepgramSession,
} from "@/lib/transcription/deepgramSession";
import {
  DEFAULT_PAUSE_TIMING_PRESET,
  getPauseTimingPreset,
  loadPauseTimingPreset,
  normalizePauseTimingPreset,
  type PauseTimingPresetConfig,
  type PauseTimingPresetId,
  savePauseTimingPreset,
} from "@/lib/transcription/pauseTimingPresets";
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
  setPauseTimingPreset: (preset: PauseTimingPresetId) => void;
  reconnectAudio: () => Promise<void>;
  setMicDeviceId: (deviceId: string | null) => Promise<void>;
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
  /** Read-on-demand access to the current answer cursor index without
   *  subscribing to high-frequency transcript updates. */
  getAnswerCursorIndex: () => number;
}

export interface TranscriptionSessionContextValue {
  sessionState: SessionState;
  errorMessage: string | null;
  isElectron: boolean | null;
  isClientReady: boolean;
  isActive: boolean;
  isBusy: boolean;
  isReconnecting: boolean;
  isSystemPaused: boolean;
  systemEnabled: boolean;
  micEnabled: boolean;
  micStatus: MicChannelStatus;
  micError: string | null;
  pauseTimingPreset: PauseTimingPresetId;
  selectedMicDeviceId: string | null;
  activeMicDeviceId: string | null;
  activeMicLabel: string | null;
  audioRecoveryNotice: string | null;
  disconnectedMicLabel: string | null;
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
  TranscriptionDataContextValue & {
    hasTranscript: boolean;
  };

const TranscriptionActionsContext =
  createContext<TranscriptionActionsContextValue | null>(null);
const TranscriptionSessionContext =
  createContext<TranscriptionSessionContextValue | null>(null);
const TranscriptionSpeakingContext =
  createContext<TranscriptionSpeakingContextValue | null>(null);
const TranscriptionDataContext =
  createContext<TranscriptionDataContextValue | null>(null);
const TranscriptionPresenceContext = createContext<boolean>(false);
const TranscriptionUtteranceContext = createContext<number>(0);
const AudioLevelStoreContext = createContext<AudioLevelStore>(
  DEFAULT_AUDIO_LEVEL_STORE,
);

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

  const [isSpeaking, setIsSpeaking] = useState(false);
  const [systemEnabled, setSystemEnabled] = useState(true);
  const [micEnabled, setMicEnabled] = useState(false);
  const [micStatus, setMicStatus] = useState<MicChannelStatus>("off");
  const [micError, setMicError] = useState<string | null>(null);
  const [pauseTimingPreset, setPauseTimingPresetState] =
    useState<PauseTimingPresetId>(DEFAULT_PAUSE_TIMING_PRESET);
  const [selectedMicDeviceId, setSelectedMicDeviceIdState] = useState<
    string | null
  >(null);
  const [activeMicDeviceId, setActiveMicDeviceId] = useState<string | null>(
    null,
  );
  const [activeMicLabel, setActiveMicLabel] = useState<string | null>(null);
  const [audioRecoveryNotice, setAudioRecoveryNotice] = useState<string | null>(
    null,
  );
  const [disconnectedMicLabel, setDisconnectedMicLabel] = useState<
    string | null
  >(null);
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
  const getAnswerCursorIndex = useCallback(
    () => answerCursorIndexRef.current,
    [],
  );

  const systemEnabledRef = useRef(systemEnabled);
  systemEnabledRef.current = systemEnabled;
  const micEnabledRef = useRef(micEnabled);
  micEnabledRef.current = micEnabled;
  const micStatusRef = useRef(micStatus);
  micStatusRef.current = micStatus;
  const pauseTimingPresetRef = useRef<PauseTimingPresetId>(pauseTimingPreset);
  const pauseTimingConfigRef = useRef<PauseTimingPresetConfig>(
    getPauseTimingPreset(pauseTimingPreset),
  );
  pauseTimingPresetRef.current = pauseTimingPreset;
  pauseTimingConfigRef.current = getPauseTimingPreset(pauseTimingPreset);
  const selectedMicDeviceIdRef = useRef(selectedMicDeviceId);
  selectedMicDeviceIdRef.current = selectedMicDeviceId;

  useEffect(() => {
    const saved = loadSelectedMicDeviceId();
    if (saved !== selectedMicDeviceIdRef.current) {
      selectedMicDeviceIdRef.current = saved;
      setSelectedMicDeviceIdState(saved);
    }
  }, []);

  const interviewCtx = useOptionalInterviewContext();
  const vocabularyProfileRef = useRef<{
    company?: string | null;
    interviewNotes?: string | null;
    jobDescription?: string | null;
    resumeText?: string | null;
  } | null>(null);
  vocabularyProfileRef.current = interviewCtx
    ? {
        company: interviewCtx.company,
        interviewNotes: interviewCtx.interviewNotes,
        jobDescription: interviewCtx.jobDescription,
        resumeText: interviewCtx.resumeText,
      }
    : null;

  const sessionHandleRef = useRef<DeepgramSessionHandle | null>(null);
  const segmentCounterRef = useRef<number>(0);
  const sessionIdRef = useRef<number>(0);
  const clearedOrStartedRef = useRef(false);

  const lastSignaledSigRef = useRef<string>("");
  const lastUtteranceBumpAtRef = useRef<number>(0);

  const audioLevelStoreRef = useRef<AudioLevelStore | null>(null);
  if (audioLevelStoreRef.current === null) {
    audioLevelStoreRef.current = createAudioLevelStore();
  }
  const audioLevelStore = audioLevelStoreRef.current;

  const persistSchedulerRef = useRef<DeferredPersistScheduler | null>(null);
  if (persistSchedulerRef.current === null) {
    persistSchedulerRef.current = createDeferredPersistScheduler(() => {
      persistSegments(finalizedSegmentsRef.current);
    });
  }

  const flushTranscriptPersist = useCallback(() => {
    persistSchedulerRef.current?.flushNow();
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
    if (
      now - lastUtteranceBumpAtRef.current <
      pauseTimingConfigRef.current.utteranceDebounceMs
    ) {
      return;
    }

    lastSignaledSigRef.current = sig;
    lastUtteranceBumpAtRef.current = now;
    setUtteranceSeq((n) => n + 1);
  }, []);

  // Single shared WebAudio monitor graph for system (bandpass + analyser) and mic (analyser).
  const audioMonitorRef = useRef<SharedAudioMonitor | null>(null);
  if (audioMonitorRef.current === null) {
    audioMonitorRef.current = createSharedAudioMonitor({
      store: audioLevelStore,
      isSystemEnabled: () => systemEnabledRef.current,
      getSilenceHangoverMs: () =>
        pauseTimingConfigRef.current.silenceHangoverMs,
      onSpeakingChange: (speaking) => setIsSpeaking(speaking),
      onSilenceHangover: bumpUtteranceSeqIfPending,
    });
  }

  const startAudioMonitor = useCallback((stream: MediaStream | null) => {
    audioMonitorRef.current?.attachSystem(stream);
  }, []);

  const startMicAudioMonitor = useCallback((stream: MediaStream | null) => {
    audioMonitorRef.current?.attachMic(stream);
  }, []);

  const stopHandle = useCallback(() => {
    audioMonitorRef.current?.stopAll();
    if (sessionHandleRef.current) {
      sessionHandleRef.current.stop();
      sessionHandleRef.current = null;
    }
    setMicStatus("off");
    setMicError(null);
    setActiveMicDeviceId(null);
    setActiveMicLabel(null);
    setAudioRecoveryNotice(null);
    setDisconnectedMicLabel(null);
  }, []);

  const toggleSystemChannel = useCallback(() => {
    const next = !systemEnabledRef.current;
    systemEnabledRef.current = next;
    setSystemEnabled(next);
    sessionHandleRef.current?.setSystemEnabled(next);
    audioMonitorRef.current?.setSystemEnabled(next);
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

  const setPauseTimingPreset = useCallback((next: PauseTimingPresetId) => {
    const normalized = normalizePauseTimingPreset(next);
    pauseTimingPresetRef.current = normalized;
    pauseTimingConfigRef.current = getPauseTimingPreset(normalized);
    savePauseTimingPreset(normalized);
    setPauseTimingPresetState(normalized);
    sessionHandleRef.current?.setPauseTimingPreset?.(normalized);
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
    setAudioRecoveryNotice(null);
    setDisconnectedMicLabel(null);

    const handle = await startDeepgramSession({
      isElectron: !!isElectron,
      initialText: finalizedTextRef.current,
      initialSystemEnabled: systemEnabledRef.current,
      initialMicEnabled: micEnabledRef.current,
      initialMicDeviceId: selectedMicDeviceIdRef.current,
      initialPauseTimingPreset: pauseTimingPresetRef.current,
      vocabularyProfile: vocabularyProfileRef.current,
      nextSegmentId: () => `segment-${segmentCounterRef.current++}`,
      onState: (s) => {
        if (sessionIdRef.current !== thisSession) return;
        setSessionState(s);
        if (s === "live") {
          setErrorMessage(null);
        }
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
      getChannelRms: (channel) => {
        if (sessionIdRef.current !== thisSession) return null;
        return audioMonitorRef.current?.consumeChannelPeakRms(channel) ?? null;
      },
      onMicStatus: (status, message) => {
        if (sessionIdRef.current !== thisSession) return;
        setMicStatus(status);
        setMicError(message ? scrubSecrets(message) : null);
      },
      onAudioRecovery: (info: AudioRecoveryInfo) => {
        if (sessionIdRef.current !== thisSession) return;
        setAudioRecoveryNotice(info.notice ? scrubSecrets(info.notice) : null);
        setDisconnectedMicLabel(info.disconnectedDeviceLabel ?? null);
        if (info.activeMicDeviceId !== undefined) {
          setActiveMicDeviceId(info.activeMicDeviceId ?? null);
        }
        if (info.activeMicLabel !== undefined) {
          setActiveMicLabel(info.activeMicLabel ?? null);
        }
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

  const reconnectAudio = useCallback(async () => {
    setErrorMessage(null);
    setMicError(null);
    if (sessionHandleRef.current) {
      await sessionHandleRef.current.reconnectAudio();
      return;
    }
    await startSession();
  }, [startSession]);

  const setMicDeviceId = useCallback(async (deviceId: string | null) => {
    const normalized = normalizeMicDeviceId(deviceId);
    selectedMicDeviceIdRef.current = normalized;
    setSelectedMicDeviceIdState(normalized);
    saveSelectedMicDeviceId(normalized);
    setMicError(null);
    setDisconnectedMicLabel(null);
    if (sessionHandleRef.current) {
      await sessionHandleRef.current.setMicDeviceId(normalized);
    }
  }, []);

  const { globalShortcutsActive } = useActiveShortcuts();

  // Dual-channel toggle shortcuts (web-only / fallback when Electron global
  // shortcuts are disabled): Alt+Shift+S (System · Interviewer) and
  // Alt+Shift+M (Mic · Me). Match on `e.code` because macOS Option+Shift
  // combinations emit non-ASCII characters in `e.key`.
  useEffect(() => {
    if (
      globalShortcutsActive ||
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function"
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (!e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey) return;
      if (isEditableTarget(e.target)) return;
      if (e.code === "KeyS") {
        e.preventDefault();
        toggleSystemChannel();
      } else if (e.code === "KeyM") {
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
  }, [globalShortcutsActive, toggleMicChannel, toggleSystemChannel]);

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

  // Hydrate persisted pause-timing preset on client mount without SSR mismatch.
  useEffect(() => {
    const savedPreset = loadPauseTimingPreset();
    pauseTimingPresetRef.current = savedPreset;
    pauseTimingConfigRef.current = getPauseTimingPreset(savedPreset);
    setPauseTimingPresetState(savedPreset);
  }, []);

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
  const isSystemPaused = sessionState === "paused";
  const isBusy =
    sessionState === "fetching-key" ||
    sessionState === "connecting" ||
    isReconnecting;
  const hasTranscript = useMemo(
    () =>
      finalizedText.trim().length > 0 ||
      interimSystemText.trim().length > 0 ||
      (interimSegments.system?.text.trim().length ?? 0) > 0 ||
      (interimSegments.mic?.text.trim().length ?? 0) > 0 ||
      finalizedSegments.some((segment) => segment.text.trim().length > 0),
    [finalizedText, interimSystemText, interimSegments, finalizedSegments],
  );

  const actionsValue = useMemo<TranscriptionActionsContextValue>(
    () => ({
      toggleSystemChannel,
      toggleMicChannel,
      setPauseTimingPreset,
      reconnectAudio,
      setMicDeviceId,
      markAnsweredUpTo,
      startSession,
      stopSession,
      clearTranscription,
      restoreSegments,
      dismissError,
      getTranscribedText,
      getTranscriptionSegments,
      getAnswerCursorIndex,
    }),
    [
      toggleSystemChannel,
      toggleMicChannel,
      setPauseTimingPreset,
      reconnectAudio,
      setMicDeviceId,
      markAnsweredUpTo,
      startSession,
      stopSession,
      clearTranscription,
      restoreSegments,
      dismissError,
      getTranscribedText,
      getTranscriptionSegments,
      getAnswerCursorIndex,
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
      isSystemPaused,
      systemEnabled,
      micEnabled,
      micStatus,
      micError,
      pauseTimingPreset,
      selectedMicDeviceId,
      activeMicDeviceId,
      activeMicLabel,
      audioRecoveryNotice,
      disconnectedMicLabel,
    }),
    [
      sessionState,
      errorMessage,
      isElectron,
      isClientReady,
      isActive,
      isBusy,
      isReconnecting,
      isSystemPaused,
      systemEnabled,
      micEnabled,
      micStatus,
      micError,
      pauseTimingPreset,
      selectedMicDeviceId,
      activeMicDeviceId,
      activeMicLabel,
      audioRecoveryNotice,
      disconnectedMicLabel,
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
          <TranscriptionPresenceContext.Provider value={hasTranscript}>
            <TranscriptionUtteranceContext.Provider value={utteranceSeq}>
              <TranscriptionDataContext.Provider value={dataValue}>
                <AudioLevelStoreContext.Provider value={audioLevelStore}>
                  {children}
                </AudioLevelStoreContext.Provider>
              </TranscriptionDataContext.Provider>
            </TranscriptionUtteranceContext.Provider>
          </TranscriptionPresenceContext.Provider>
        </TranscriptionSpeakingContext.Provider>
      </TranscriptionSessionContext.Provider>
    </TranscriptionActionsContext.Provider>
  );
}

export function useAudioLevel(): number {
  const store = useContext(AudioLevelStoreContext);
  return useSyncExternalStore(
    store.subscribeSystem,
    store.getSystemLevel,
    store.getServerSnapshot,
  );
}

export function useMicAudioLevel(): number {
  const store = useContext(AudioLevelStoreContext);
  return useSyncExternalStore(
    store.subscribeMic,
    store.getMicLevel,
    store.getServerSnapshot,
  );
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

export function useHasTranscript(): boolean {
  return useContext(TranscriptionPresenceContext);
}

export function useTranscriptionUtteranceSeq(): number {
  return useContext(TranscriptionUtteranceContext);
}

export function useOptionalTranscriptionData(): TranscriptionDataContextValue | null {
  return useContext(TranscriptionDataContext);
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

export function usePauseTimingPreset(): {
  pauseTimingPreset: PauseTimingPresetId;
  setPauseTimingPreset: (preset: PauseTimingPresetId) => void;
} {
  const session = useContext(TranscriptionSessionContext);
  const actions = useContext(TranscriptionActionsContext);
  const [fallbackPreset, setFallbackPreset] = useState<PauseTimingPresetId>(
    DEFAULT_PAUSE_TIMING_PRESET,
  );

  useEffect(() => {
    if (session) return;
    setFallbackPreset(loadPauseTimingPreset());
  }, [session]);

  const setFallback = useCallback((next: PauseTimingPresetId) => {
    const saved = savePauseTimingPreset(next);
    setFallbackPreset(saved);
  }, []);

  if (session && actions) {
    return {
      pauseTimingPreset: session.pauseTimingPreset,
      setPauseTimingPreset: actions.setPauseTimingPreset,
    };
  }
  return {
    pauseTimingPreset: fallbackPreset,
    setPauseTimingPreset: setFallback,
  };
}

export function useTranscription(): TranscriptionContextValue {
  const actions = useTranscriptionActions();
  const session = useTranscriptionSession();
  const speaking = useTranscriptionSpeaking();
  const hasTranscript = useHasTranscript();
  const data = useTranscriptionData();
  return useMemo(
    () => ({
      ...data,
      ...session,
      ...speaking,
      ...actions,
      hasTranscript,
    }),
    [data, session, speaking, actions, hasTranscript],
  );
}
