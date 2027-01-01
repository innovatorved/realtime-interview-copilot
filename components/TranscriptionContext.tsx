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
import { useClientReady } from "@/hooks/useClientReady";
import { scrubSecrets } from "@/lib/api-errors";
import { isEditableTarget } from "@/lib/browser-utils";
import {
  type AudioLevelStore,
  createAudioLevelStore,
  createSharedAudioMonitor,
  DEFAULT_AUDIO_LEVEL_STORE,
  type SharedAudioMonitor,
} from "@/lib/transcription/audioMonitor";
import {
  type DeepgramSessionHandle,
  type MicChannelStatus,
  type SessionState,
  startDeepgramSession,
} from "@/lib/transcription/deepgramSession";
import { mergeSegments } from "@/lib/transcription/segmentMerger";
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
  systemEnabled: boolean;
  micEnabled: boolean;
  micStatus: MicChannelStatus;
  micError: string | null;
}

export interface TranscriptionSpeakingContextValue {
  isSpeaking: boolean;
}

export interface TranscriptionDataContextValue {
  transcribedText: string;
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

const UTTERANCE_DEBOUNCE_MS = 650;


export function TranscriptionProvider({ children }: { children: ReactNode }) {
  const isClientReady = useClientReady();
  const { isElectron } = useAppBackdrop();

  const [sessionState, setSessionState] = useState<SessionState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [transcribedText, setTranscribedText] = useState<string>("");
  const [transcriptionSegments, setTranscriptionSegments] = useState<
    TranscriptionSegment[]
  >([]);
  const [hasRestoredTranscript, setHasRestoredTranscript] = useState(false);

  const [isSpeaking, setIsSpeaking] = useState(false);
  const [systemEnabled, setSystemEnabled] = useState(true);
  const [micEnabled, setMicEnabled] = useState(true);
  const [micStatus, setMicStatus] = useState<MicChannelStatus>("off");
  const [micError, setMicError] = useState<string | null>(null);
  const [utteranceSeq, setUtteranceSeq] = useState(0);
  const [answerCursorIndex, setAnswerCursorIndex] = useState(0);

  const transcribedTextRef = useRef("");
  transcribedTextRef.current = transcribedText;
  const getTranscribedText = useCallback(() => transcribedTextRef.current, []);

  const transcriptionSegmentsRef = useRef(transcriptionSegments);
  transcriptionSegmentsRef.current = transcriptionSegments;
  const getTranscriptionSegments = useCallback(
    () => transcriptionSegmentsRef.current,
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

  const bumpUtteranceSeqIfPending = useCallback(() => {
    const segs = transcriptionSegmentsRef.current;
    const cursor = Math.max(
      0,
      Math.min(answerCursorIndexRef.current, segs.length),
    );
    if (segs.length <= cursor) return;

    let lastInterviewerSeg: TranscriptionSegment | null = null;
    for (let i = segs.length - 1; i >= cursor; i--) {
      if (isInterviewerSegment(segs[i]) && segs[i].text.trim()) {
        lastInterviewerSeg = segs[i];
        break;
      }
    }
    if (!lastInterviewerSeg) return;

    const sig = `${segs.length}:${lastInterviewerSeg.id}:${lastInterviewerSeg.text.trim()}`;
    if (sig === lastSignaledSigRef.current) return;

    const now = Date.now();
    if (now - lastUtteranceBumpAtRef.current < UTTERANCE_DEBOUNCE_MS) return;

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

  const markAnsweredUpTo = useCallback((segmentCount?: number) => {
    const len = transcriptionSegmentsRef.current.length;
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
      initialText: transcribedTextRef.current,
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
        setTranscribedText(updater);
      },
      onSegment: (segment) => {
        if (sessionIdRef.current !== thisSession) return;
        setTranscriptionSegments((prev) => {
          const next = mergeSegments(prev, segment);
          transcriptionSegmentsRef.current = next;
          return next;
        });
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

  const lastFinalSignatureRef = useRef("");
  const persistSchedulerRef = useRef<DeferredPersistScheduler | null>(null);
  if (persistSchedulerRef.current === null) {
    persistSchedulerRef.current = createDeferredPersistScheduler(() => {
      persistSegments(transcriptionSegmentsRef.current);
    });
  }

  const flushTranscriptPersist = useCallback(() => {
    persistSchedulerRef.current?.flushNow();
  }, []);

  useEffect(() => {
    let finalCount = 0;
    let lastFinal: TranscriptionSegment | null = null;
    for (const seg of transcriptionSegments) {
      if (seg.isFinal !== false) {
        finalCount++;
        lastFinal = seg;
      }
    }
    const signature = lastFinal
      ? `${finalCount}:${lastFinal.id}:${lastFinal.text}`
      : "";
    if (!clearedOrStartedRef.current) {
      lastFinalSignatureRef.current = signature;
      return;
    }
    if (signature && signature !== lastFinalSignatureRef.current) {
      lastFinalSignatureRef.current = signature;
      persistSchedulerRef.current?.markDirtyAndSchedule();
    } else if (!signature) {
      lastFinalSignatureRef.current = "";
    }
  }, [transcriptionSegments]);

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
    lastFinalSignatureRef.current = "";
    persistSchedulerRef.current?.cancel();
    lastSignaledSigRef.current = "";
    sessionHandleRef.current?.resetText();
    setTranscribedText("");
    setTranscriptionSegments([]);
    transcriptionSegmentsRef.current = [];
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
      lastSignaledSigRef.current = "";
      sessionHandleRef.current?.resetText();
      const cloned = segments.map((s) => ({
        ...s,
        words: Array.isArray(s.words) ? s.words.map((w) => ({ ...w })) : [],
      }));
      const joinedText = cloned
        .map((s) => s.text.trim())
        .filter(Boolean)
        .join(" ");
      const cursor =
        typeof options?.answerCursorIndex === "number"
          ? Math.max(0, Math.min(options.answerCursorIndex, cloned.length))
          : 0;
      transcriptionSegmentsRef.current = cloned;
      transcribedTextRef.current = joinedText;
      answerCursorIndexRef.current = cursor;
      setTranscriptionSegments(cloned);
      setTranscribedText(joinedText);
      setAnswerCursorIndex(cursor);
      setHasRestoredTranscript(options?.hasRestoredTranscript ?? false);
      if (cloned.length > 0) {
        persistSegments(cloned);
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
      setTranscriptionSegments(saved);
      transcriptionSegmentsRef.current = saved;
      setTranscribedText(
        saved
          .map((s) => s.text.trim())
          .filter(Boolean)
          .join(" "),
      );
      setHasRestoredTranscript(true);
    }

    void loadPersistedSegmentsAsync().then((idbSaved) => {
      if (clearedOrStartedRef.current) return;
      if (idbSaved.length > saved.length) {
        setTranscriptionSegments(idbSaved);
        transcriptionSegmentsRef.current = idbSaved;
        setTranscribedText(
          idbSaved
            .map((s) => s.text.trim())
            .filter(Boolean)
            .join(" "),
        );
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
  const hasTranscript = useMemo(
    () =>
      transcribedText.trim().length > 0 ||
      transcriptionSegments.some((segment) => segment.text.trim().length > 0),
    [transcribedText, transcriptionSegments],
  );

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
      getAnswerCursorIndex,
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

  const dataValue = useMemo<TranscriptionDataContextValue>(
    () => ({
      transcribedText,
      transcriptionSegments,
      utteranceSeq,
      answerCursorIndex,
      hasRestoredTranscript,
    }),
    [
      transcribedText,
      transcriptionSegments,
      utteranceSeq,
      answerCursorIndex,
      hasRestoredTranscript,
    ],
  );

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
