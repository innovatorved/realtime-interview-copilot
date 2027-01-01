"use client";

/**
 * Shared Copilot/Summarizer output, mode flag, auto-answer VAD status,
 * focused question, and Q&A turn history for full + compact surfaces.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { CompactOutputMode } from "@/components/compact/OutputPanel";
import {
  APP_SESSION_KEYS,
  readAppSession,
  writeAppSession,
} from "@/lib/app-session-storage";
import {
  buildSessionMeta,
  clearPersistedTurns,
  createSessionSnapshot,
  createUndoRollbackManager,
  deleteArchivedSession,
  hasSessionSnapshotData,
  loadArchivedSession,
  loadArchivedSessionIndex,
  loadPersistedTurns,
  persistTurns,
  saveArchivedSession,
  SESSION_UNDO_WINDOW_MS,
  updateArchivedSession,
  type ArchivedAskMessage,
  type ArchivedSessionMeta,
  type ArchivedSessionSnapshot,
  type ArchiveReason,
  type CopilotTurn,
  type PendingUndoRecord,
  type SessionDebrief,
} from "@/lib/interview-memory";
import { FLAGS } from "@/lib/types";
import {
  createAndStoreAiSessionId,
  getOrCreateAiSessionId,
} from "@/lib/ai-observability";
import {
  useTranscriptionActions,
  useTranscriptionSpeaking,
} from "@/components/TranscriptionContext";
import { type ReadAloudHandle, useReadAloud } from "@/hooks/useReadAloud";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@/lib/read-aloud";

export type AutoAnswerStatus = "off" | "listening" | "speaking" | "thinking";

export interface AskChatBridge {
  getMessages: () => ArchivedAskMessage[];
  restoreMessages: (messages: ArchivedAskMessage[]) => void;
  reset: () => void;
}

export interface ArchiveActiveSessionOptions {
  reason?: ArchiveReason;
  scope?: "full" | "transcript-only";
}

const TURN_SESSION_ID = "active";
const MAX_TURNS_IN_MEMORY = 200;

export type CopilotSessionValue = {
  /** True when there is non-empty completion text (changes only on empty <-> non-empty transitions). */
  hasCompletion: boolean;
  /** Read-on-demand access to the latest completion text without subscribing to 30ms token flushes. */
  getCompletion: () => string;
  setCompletion: Dispatch<SetStateAction<string>>;
  flag: FLAGS;
  setFlag: Dispatch<SetStateAction<FLAGS>>;
  outputMode: CompactOutputMode;
  setOutputMode: Dispatch<SetStateAction<CompactOutputMode>>;
  autoAnswer: boolean;
  setAutoAnswer: (v: boolean) => void;
  autoAnswerStatus: AutoAnswerStatus;
  setAutoAnswerStatus: (s: AutoAnswerStatus) => void;
  focusedQuestion: string;
  setFocusedQuestion: (q: string) => void;
  aiSessionId: string;
  turns: CopilotTurn[];
  activeTurnIndex: number;
  canGoPrevTurn: boolean;
  canGoNextTurn: boolean;
  goPrevTurn: () => void;
  goNextTurn: () => void;
  goLatestTurn: () => void;
  pushCompletedTurn: (turn: CopilotTurn) => void;
  clearTurns: () => void;
  archivedSessions: ArchivedSessionMeta[];
  archivedSessionDetails: Record<string, ArchivedSessionSnapshot>;
  ensureArchiveIndexLoaded: () => Promise<ArchivedSessionMeta[]>;
  loadArchivedSessionDetail: (
    sessionId: string,
  ) => Promise<ArchivedSessionSnapshot | null>;
  pendingUndo: PendingUndoRecord | null;
  archiveActiveSession: (
    options?: ArchiveActiveSessionOptions,
  ) => Promise<ArchivedSessionSnapshot | null>;
  savePracticeSessionArchive: (
    snapshot: ArchivedSessionSnapshot,
  ) => Promise<ArchivedSessionSnapshot | null>;
  restoreSessionSnapshot: (
    snapshot: ArchivedSessionSnapshot,
  ) => Promise<ArchivedSessionSnapshot | null>;
  undoLastReset: () => Promise<boolean>;
  dismissUndo: () => void;
  pauseUndo: () => void;
  resumeUndo: () => void;
  extendUndo: (additionalMs?: number) => void;
  disableUndoTimeout: () => void;
  updateSessionDebrief: (
    sessionId: string,
    debrief: SessionDebrief | null,
  ) => Promise<void>;
  deleteSessionArchive: (sessionId: string) => Promise<void>;
  registerAskChatBridge: (bridge: AskChatBridge | null) => void;
};

const DEFAULT_READ_ALOUD_HANDLE: ReadAloudHandle = {
  isSupported: false,
  isSpeaking: false,
  voices: [],
  autoReadAloud: DEFAULT_READ_ALOUD_SETTINGS.autoReadAloud,
  setAutoReadAloud: () => {},
  rate: DEFAULT_READ_ALOUD_SETTINGS.rate,
  setRate: () => {},
  voiceURI: DEFAULT_READ_ALOUD_SETTINGS.voiceURI,
  setVoiceURI: () => {},
  speak: () => false,
  stop: () => {},
  toggleSpeak: () => {},
};

export const CopilotSessionContext = createContext<CopilotSessionValue | null>(
  null,
);
const CopilotCompletionContext = createContext<string>("");
const CopilotReadAloudContext = createContext<ReadAloudHandle>(
  DEFAULT_READ_ALOUD_HANDLE,
);

function readFlag(): FLAGS {
  const stored = readAppSession(APP_SESSION_KEYS.flag);
  return stored === FLAGS.SUMMARIZER ? FLAGS.SUMMARIZER : FLAGS.COPILOT;
}

function readOutputMode(): CompactOutputMode {
  const stored = readAppSession(APP_SESSION_KEYS.outputMode);
  return stored === "chat" ? "chat" : "transcript";
}

function readAutoAnswer(): boolean {
  return readAppSession(APP_SESSION_KEYS.autoAnswer) === "1";
}

export function CopilotSessionProvider({ children }: { children: ReactNode }) {
  const [completion, setCompletion] = useState("");
  const [flag, setFlag] = useState<FLAGS>(FLAGS.COPILOT);
  const [outputMode, setOutputMode] = useState<CompactOutputMode>("transcript");
  const [autoAnswer, setAutoAnswerState] = useState(false);
  const [autoAnswerStatus, setAutoAnswerStatus] =
    useState<AutoAnswerStatus>("off");
  const [focusedQuestion, setFocusedQuestion] = useState("");
  const [aiSessionId, setAiSessionId] = useState(() =>
    getOrCreateAiSessionId(APP_SESSION_KEYS.copilotAiSession, "copilot"),
  );
  const [turns, setTurns] = useState<CopilotTurn[]>([]);
  const [activeTurnIndex, setActiveTurnIndex] = useState(-1);
  const [archivedSessions, setArchivedSessions] = useState<
    ArchivedSessionMeta[]
  >([]);
  const [archivedSessionDetails, setArchivedSessionDetails] = useState<
    Record<string, ArchivedSessionSnapshot>
  >({});
  const [pendingUndo, setPendingUndo] = useState<PendingUndoRecord | null>(
    null,
  );
  const [ready, setReady] = useState(false);

  const readAloud = useReadAloud();
  const readAloudRef = useRef(readAloud);
  readAloudRef.current = readAloud;

  const { isSpeaking } = useTranscriptionSpeaking();
  const {
    getTranscriptionSegments,
    getAnswerCursorIndex,
    clearTranscription,
    restoreSegments,
  } = useTranscriptionActions();
  const turnsRef = useRef<CopilotTurn[]>(turns);
  turnsRef.current = turns;
  const activeTurnIndexRef = useRef(activeTurnIndex);
  activeTurnIndexRef.current = activeTurnIndex;
  const completionRef = useRef(completion);
  completionRef.current = completion;
  const focusedQuestionRef = useRef(focusedQuestion);
  focusedQuestionRef.current = focusedQuestion;
  const archivedSessionsRef = useRef<ArchivedSessionMeta[]>(archivedSessions);
  archivedSessionsRef.current = archivedSessions;
  const archivedSessionDetailsRef = useRef<
    Record<string, ArchivedSessionSnapshot>
  >(archivedSessionDetails);
  archivedSessionDetailsRef.current = archivedSessionDetails;
  const archiveIndexLoadedRef = useRef(false);
  const archiveIndexPromiseRef = useRef<Promise<ArchivedSessionMeta[]> | null>(
    null,
  );
  const detailLoadsInFlightRef = useRef<
    Map<string, Promise<ArchivedSessionSnapshot | null>>
  >(new Map());
  const getCompletion = useCallback(() => completionRef.current, []);
  const clearedBeforeHydrateRef = useRef(false);
  const askChatBridgeRef = useRef<AskChatBridge | null>(null);
  const undoManagerRef = useRef<ReturnType<
    typeof createUndoRollbackManager
  > | null>(null);
  const getUndoManager = useCallback(() => {
    if (!undoManagerRef.current) {
      undoManagerRef.current = createUndoRollbackManager();
    }
    return undoManagerRef.current;
  }, []);

  useEffect(() => {
    setAutoAnswerStatus((prev) => {
      if (!autoAnswer) return "off";
      if (prev === "thinking") return prev;
      return isSpeaking ? "speaking" : "listening";
    });
  }, [autoAnswer, isSpeaking]);

  useEffect(() => {
    setCompletion(readAppSession(APP_SESSION_KEYS.completion));
    setFlag(readFlag());
    setOutputMode(readOutputMode());
    const savedAuto = readAutoAnswer();
    setAutoAnswerState(savedAuto);
    setAutoAnswerStatus(savedAuto ? "listening" : "off");
    setReady(true);

    void loadPersistedTurns(TURN_SESSION_ID).then((loaded) => {
      if (
        clearedBeforeHydrateRef.current ||
        loaded.length === 0 ||
        turnsRef.current.length > 0
      ) {
        return;
      }
      turnsRef.current = loaded;
      activeTurnIndexRef.current = loaded.length - 1;
      setTurns(loaded);
      setActiveTurnIndex(loaded.length - 1);
    });
  }, []);

  useEffect(() => {
    return () => {
      undoManagerRef.current?.dismiss();
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => {
      writeAppSession(APP_SESSION_KEYS.completion, completionRef.current);
    }, 500);
    return () => clearTimeout(timer);
  }, [completion, ready]);

  useEffect(() => {
    return () => {
      if (completionRef.current) {
        writeAppSession(APP_SESSION_KEYS.completion, completionRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    writeAppSession(APP_SESSION_KEYS.flag, flag);
  }, [flag, ready]);

  useEffect(() => {
    if (!ready) return;
    writeAppSession(APP_SESSION_KEYS.outputMode, outputMode);
  }, [outputMode, ready]);

  useEffect(() => {
    if (!ready) return;
    writeAppSession(APP_SESSION_KEYS.autoAnswer, autoAnswer ? "1" : "");
  }, [autoAnswer, ready]);

  const setAutoAnswer = useCallback((v: boolean) => {
    setAutoAnswerState(v);
    setAutoAnswerStatus((prev) => {
      if (!v) return "off";
      return prev === "off" ? "listening" : prev;
    });
  }, []);

  const goPrevTurn = useCallback(() => {
    readAloudRef.current.stop();
    const list = turnsRef.current;
    if (list.length === 0) {
      activeTurnIndexRef.current = -1;
      setActiveTurnIndex(-1);
      return;
    }
    const idx = activeTurnIndexRef.current;
    const next = Math.max(0, (idx < 0 ? list.length - 1 : idx) - 1);
    activeTurnIndexRef.current = next;
    setActiveTurnIndex(next);
    const t = list[next];
    if (t) {
      setCompletion(t.answer);
      setFocusedQuestion(t.kind === "summarizer" ? "" : t.question);
    }
  }, []);

  const goNextTurn = useCallback(() => {
    readAloudRef.current.stop();
    const list = turnsRef.current;
    if (list.length === 0) {
      activeTurnIndexRef.current = -1;
      setActiveTurnIndex(-1);
      return;
    }
    const next = Math.min(list.length - 1, activeTurnIndexRef.current + 1);
    activeTurnIndexRef.current = next;
    setActiveTurnIndex(next);
    const t = list[next];
    if (t) {
      setCompletion(t.answer);
      setFocusedQuestion(t.kind === "summarizer" ? "" : t.question);
    }
  }, []);

  const goLatestTurn = useCallback(() => {
    readAloudRef.current.stop();
    const list = turnsRef.current;
    if (list.length === 0) {
      activeTurnIndexRef.current = -1;
      setActiveTurnIndex(-1);
      return;
    }
    const lastIdx = list.length - 1;
    activeTurnIndexRef.current = lastIdx;
    setActiveTurnIndex(lastIdx);
    const t = list[lastIdx];
    if (t) {
      setCompletion(t.answer);
      setFocusedQuestion(t.kind === "summarizer" ? "" : t.question);
    }
  }, []);

  const pushCompletedTurn = useCallback((turn: CopilotTurn) => {
    const normalized: CopilotTurn = {
      ...turn,
      sessionId: turn.sessionId ?? TURN_SESSION_ID,
    };
    const next = [...turnsRef.current, normalized].slice(-MAX_TURNS_IN_MEMORY);
    turnsRef.current = next;
    activeTurnIndexRef.current = next.length - 1;
    setTurns(next);
    setActiveTurnIndex(next.length - 1);
    void persistTurns(TURN_SESSION_ID, next);
    if (
      readAloudRef.current.autoReadAloud &&
      readAloudRef.current.isSupported &&
      normalized.answer.trim()
    ) {
      readAloudRef.current.speak(normalized.answer);
    }
  }, []);

  const clearTurns = useCallback(() => {
    readAloudRef.current.stop();
    clearedBeforeHydrateRef.current = true;
    turnsRef.current = [];
    setTurns([]);
    setActiveTurnIndex(-1);
    setCompletion("");
    setFocusedQuestion("");
    setAiSessionId(
      createAndStoreAiSessionId(APP_SESSION_KEYS.copilotAiSession, "copilot"),
    );
    void clearPersistedTurns(TURN_SESSION_ID);
  }, []);

  const ensureArchiveIndexLoaded = useCallback(async (): Promise<
    ArchivedSessionMeta[]
  > => {
    if (archiveIndexLoadedRef.current) {
      return archivedSessionsRef.current;
    }
    if (!archiveIndexPromiseRef.current) {
      archiveIndexPromiseRef.current = loadArchivedSessionIndex()
        .then((loaded) => {
          archiveIndexLoadedRef.current = true;
          archivedSessionsRef.current = loaded;
          setArchivedSessions(loaded);
          return loaded;
        })
        .finally(() => {
          archiveIndexPromiseRef.current = null;
        });
    }
    return archiveIndexPromiseRef.current;
  }, []);

  const loadArchivedSessionDetail = useCallback(
    async (sessionId: string): Promise<ArchivedSessionSnapshot | null> => {
      const cached = archivedSessionDetailsRef.current[sessionId];
      if (cached) return cached;
      const inFlight = detailLoadsInFlightRef.current.get(sessionId);
      if (inFlight) return inFlight;
      const promise = loadArchivedSession(sessionId)
        .then((loaded) => {
          if (loaded) {
            setArchivedSessionDetails((prev) => ({
              ...prev,
              [sessionId]: loaded,
            }));
          }
          return loaded;
        })
        .finally(() => {
          detailLoadsInFlightRef.current.delete(sessionId);
        });
      detailLoadsInFlightRef.current.set(sessionId, promise);
      return promise;
    },
    [],
  );

  const registerAskChatBridge = useCallback((bridge: AskChatBridge | null) => {
    askChatBridgeRef.current = bridge;
  }, []);

  const applySessionSnapshot = useCallback(
    (snapshot: ArchivedSessionSnapshot) => {
      readAloudRef.current.stop();
      clearedBeforeHydrateRef.current = true;
      restoreSegments(snapshot.segments, {
        answerCursorIndex:
          snapshot.answerCursorIndex ?? snapshot.segments.length,
        hasRestoredTranscript: false,
      });

      const restoredTurns = snapshot.turns.slice(-MAX_TURNS_IN_MEMORY);
      turnsRef.current = restoredTurns;
      const lastIdx = restoredTurns.length - 1;
      activeTurnIndexRef.current = lastIdx;
      setTurns(restoredTurns);
      setActiveTurnIndex(lastIdx);
      if (restoredTurns.length > 0) {
        void persistTurns(TURN_SESSION_ID, restoredTurns);
      } else {
        void clearPersistedTurns(TURN_SESSION_ID);
      }

      const restoredCompletion =
        snapshot.completion ||
        (lastIdx >= 0 ? (restoredTurns[lastIdx]?.answer ?? "") : "");
      completionRef.current = restoredCompletion;
      setCompletion(restoredCompletion);
      writeAppSession(APP_SESSION_KEYS.completion, restoredCompletion);

      const restoredQuestion =
        snapshot.focusedQuestion ??
        (lastIdx >= 0 && restoredTurns[lastIdx]?.kind !== "summarizer"
          ? (restoredTurns[lastIdx]?.question ?? "")
          : "");
      focusedQuestionRef.current = restoredQuestion;
      setFocusedQuestion(restoredQuestion);

      askChatBridgeRef.current?.restoreMessages(snapshot.askMessages);
    },
    [restoreSegments],
  );

  const restoreSessionSnapshot = useCallback(
    async (
      snapshot: ArchivedSessionSnapshot,
    ): Promise<ArchivedSessionSnapshot | null> => {
      const currentSegments = getTranscriptionSegments();
      const currentTurns = turnsRef.current;
      const currentAskMessages = askChatBridgeRef.current?.getMessages() ?? [];
      const currentCompletion = completionRef.current;
      const currentFocusedQuestion = focusedQuestionRef.current;
      const currentCursor = getAnswerCursorIndex();

      const hasActiveData = hasSessionSnapshotData({
        segments: currentSegments,
        turns: currentTurns,
        askMessages: currentAskMessages,
        completion: currentCompletion,
      });

      if (!hasActiveData) {
        applySessionSnapshot(snapshot);
        return null;
      }

      const previousSnapshot = createSessionSnapshot({
        reason: "resume-session",
        segments: currentSegments,
        turns: currentTurns,
        askMessages: currentAskMessages,
        completion: currentCompletion,
        focusedQuestion: currentFocusedQuestion,
        answerCursorIndex: currentCursor,
      });

      // Replace active state immediately so UI switches without waiting on IDB.
      applySessionSnapshot(snapshot);

      if (!previousSnapshot) return null;

      const saveResult = await saveArchivedSession(previousSnapshot);
      if (saveResult.ok) {
        archiveIndexLoadedRef.current = true;
        archivedSessionsRef.current = saveResult.sessions;
        setArchivedSessions(saveResult.sessions);
        const storedSnapshot = saveResult.snapshot ?? previousSnapshot;
        setArchivedSessionDetails((prev) => ({
          ...prev,
          [storedSnapshot.id]: storedSnapshot,
        }));
      } else {
        console.warn(
          "[CopilotSession] Failed to archive active session on resume; keeping in-memory undo snapshot:",
          saveResult.error,
        );
      }

      const record = getUndoManager().schedule(previousSnapshot, {
        scope: "full",
        persistedToArchive: saveResult.ok,
        windowMs: SESSION_UNDO_WINDOW_MS,
        onExpire: () => {
          setPendingUndo(null);
        },
      });
      setPendingUndo(record);
      return previousSnapshot;
    },
    [
      applySessionSnapshot,
      getAnswerCursorIndex,
      getTranscriptionSegments,
      getUndoManager,
    ],
  );

  const archiveActiveSession = useCallback(
    async (
      options?: ArchiveActiveSessionOptions,
    ): Promise<ArchivedSessionSnapshot | null> => {
      const scope = options?.scope ?? "full";
      const reason =
        options?.reason ??
        (scope === "transcript-only" ? "clear-transcript" : "new-session");

      const currentSegments = getTranscriptionSegments();
      const currentTurns = turnsRef.current;
      const currentAskMessages = askChatBridgeRef.current?.getMessages() ?? [];
      const currentCompletion = completionRef.current;
      const currentFocusedQuestion = focusedQuestionRef.current;
      const currentCursor = getAnswerCursorIndex();

      if (scope === "transcript-only") {
        const hasTranscript = currentSegments.some(
          (s) => s.text.trim().length > 0,
        );
        if (!hasTranscript) return null;
      }

      const snapshot = createSessionSnapshot({
        reason,
        segments: currentSegments,
        turns: currentTurns,
        askMessages: currentAskMessages,
        completion: currentCompletion,
        focusedQuestion: currentFocusedQuestion,
        answerCursorIndex: currentCursor,
      });

      if (!snapshot) return null;

      // Clear active state immediately so UI responds instantaneously.
      if (scope === "transcript-only") {
        clearTranscription();
      } else {
        clearTranscription();
        setCompletion("");
        writeAppSession(APP_SESSION_KEYS.completion, "");
        clearTurns();
        askChatBridgeRef.current?.reset();
      }

      const saveResult = await saveArchivedSession(snapshot);
      if (saveResult.ok) {
        archiveIndexLoadedRef.current = true;
        archivedSessionsRef.current = saveResult.sessions;
        setArchivedSessions(saveResult.sessions);
        const storedSnapshot = saveResult.snapshot ?? snapshot;
        setArchivedSessionDetails((prev) => ({
          ...prev,
          [storedSnapshot.id]: storedSnapshot,
        }));
      } else {
        console.warn(
          "[CopilotSession] Failed to archive session to IndexedDB; keeping in-memory undo snapshot:",
          saveResult.error,
        );
      }

      const record = getUndoManager().schedule(snapshot, {
        scope,
        persistedToArchive: saveResult.ok,
        windowMs: SESSION_UNDO_WINDOW_MS,
        onExpire: () => {
          setPendingUndo(null);
        },
      });
      setPendingUndo(record);
      return snapshot;
    },
    [
      clearTranscription,
      clearTurns,
      getAnswerCursorIndex,
      getTranscriptionSegments,
      getUndoManager,
    ],
  );

  const savePracticeSessionArchive = useCallback(
    async (
      snapshot: ArchivedSessionSnapshot,
    ): Promise<ArchivedSessionSnapshot | null> => {
      const saveResult = await saveArchivedSession(snapshot);
      const savedSnapshot = saveResult.snapshot ?? snapshot;
      setArchivedSessionDetails((prev) => ({
        ...prev,
        [savedSnapshot.id]: savedSnapshot,
      }));
      if (saveResult.ok) {
        setArchivedSessions(saveResult.sessions);
      } else {
        const meta = buildSessionMeta(savedSnapshot);
        setArchivedSessions((prev) => [
          meta,
          ...prev.filter((item) => item.id !== meta.id),
        ]);
      }
      return savedSnapshot;
    },
    [],
  );

  const undoLastReset = useCallback(async (): Promise<boolean> => {
    const record = getUndoManager().undo();
    setPendingUndo(null);
    if (!record) return false;

    if (record.scope === "transcript-only") {
      restoreSegments(record.snapshot.segments, {
        answerCursorIndex: record.snapshot.answerCursorIndex ?? 0,
        hasRestoredTranscript: false,
      });
    } else {
      applySessionSnapshot(record.snapshot);
    }

    if (record.persistedToArchive) {
      const res = await deleteArchivedSession(record.snapshot.id);
      setArchivedSessionDetails((prev) => {
        if (!(record.snapshot.id in prev)) return prev;
        const next = { ...prev };
        delete next[record.snapshot.id];
        return next;
      });
      if (res.ok) {
        archiveIndexLoadedRef.current = true;
        archivedSessionsRef.current = res.sessions;
        setArchivedSessions(res.sessions);
      } else {
        setArchivedSessions((prev) =>
          prev.filter((s) => s.id !== record.snapshot.id),
        );
      }
    }

    return true;
  }, [applySessionSnapshot, getUndoManager, restoreSegments]);

  const dismissUndo = useCallback(() => {
    getUndoManager().dismiss();
    setPendingUndo(null);
  }, [getUndoManager]);

  const pauseUndo = useCallback(() => {
    setPendingUndo(getUndoManager().pause());
  }, [getUndoManager]);

  const resumeUndo = useCallback(() => {
    setPendingUndo(getUndoManager().resume());
  }, [getUndoManager]);

  const extendUndo = useCallback(
    (additionalMs?: number) => {
      setPendingUndo(getUndoManager().extend(additionalMs));
    },
    [getUndoManager],
  );

  const disableUndoTimeout = useCallback(() => {
    setPendingUndo(getUndoManager().disableTimeout());
  }, [getUndoManager]);

  const updateSessionDebrief = useCallback(
    async (sessionId: string, debrief: SessionDebrief | null) => {
      const hasDebrief = Boolean(debrief);
      setArchivedSessionDetails((prev) => {
        const existing = prev[sessionId];
        if (!existing) return prev;
        return { ...prev, [sessionId]: { ...existing, debrief } };
      });
      setArchivedSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId && s.hasDebrief !== hasDebrief
            ? { ...s, hasDebrief }
            : s,
        ),
      );
      const res = await updateArchivedSession(sessionId, { debrief });
      if (res.ok) {
        if (res.snapshot) {
          const updatedSnapshot = res.snapshot;
          setArchivedSessionDetails((prev) => ({
            ...prev,
            [sessionId]: updatedSnapshot,
          }));
        }
        if (res.sessions) {
          archiveIndexLoadedRef.current = true;
          archivedSessionsRef.current = res.sessions;
          setArchivedSessions(res.sessions);
        }
      }
    },
    [],
  );

  const deleteSessionArchive = useCallback(async (sessionId: string) => {
    setArchivedSessions((prev) => prev.filter((s) => s.id !== sessionId));
    setArchivedSessionDetails((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    const res = await deleteArchivedSession(sessionId);
    if (res.ok) {
      archiveIndexLoadedRef.current = true;
      archivedSessionsRef.current = res.sessions;
      setArchivedSessions(res.sessions);
    }
  }, []);

  const hasCompletion = completion.trim().length > 0;
  const canGoPrevTurn = turns.length > 1 && activeTurnIndex > 0;
  const canGoNextTurn =
    turns.length > 1 &&
    activeTurnIndex >= 0 &&
    activeTurnIndex < turns.length - 1;

  const value = useMemo<CopilotSessionValue>(
    () => ({
      hasCompletion,
      getCompletion,
      setCompletion,
      flag,
      setFlag,
      outputMode,
      setOutputMode,
      autoAnswer,
      setAutoAnswer,
      autoAnswerStatus,
      setAutoAnswerStatus,
      focusedQuestion,
      setFocusedQuestion,
      aiSessionId,
      turns,
      activeTurnIndex,
      canGoPrevTurn,
      canGoNextTurn,
      goPrevTurn,
      goNextTurn,
      goLatestTurn,
      pushCompletedTurn,
      clearTurns,
      archivedSessions,
      archivedSessionDetails,
      ensureArchiveIndexLoaded,
      loadArchivedSessionDetail,
      pendingUndo,
      archiveActiveSession,
      savePracticeSessionArchive,
      restoreSessionSnapshot,
      undoLastReset,
      dismissUndo,
      pauseUndo,
      resumeUndo,
      extendUndo,
      disableUndoTimeout,
      updateSessionDebrief,
      deleteSessionArchive,
      registerAskChatBridge,
    }),
    [
      hasCompletion,
      getCompletion,
      flag,
      outputMode,
      autoAnswer,
      setAutoAnswer,
      autoAnswerStatus,
      focusedQuestion,
      aiSessionId,
      turns,
      activeTurnIndex,
      canGoPrevTurn,
      canGoNextTurn,
      goPrevTurn,
      goNextTurn,
      goLatestTurn,
      pushCompletedTurn,
      clearTurns,
      archivedSessions,
      archivedSessionDetails,
      ensureArchiveIndexLoaded,
      loadArchivedSessionDetail,
      pendingUndo,
      archiveActiveSession,
      savePracticeSessionArchive,
      restoreSessionSnapshot,
      undoLastReset,
      dismissUndo,
      pauseUndo,
      resumeUndo,
      extendUndo,
      disableUndoTimeout,
      updateSessionDebrief,
      deleteSessionArchive,
      registerAskChatBridge,
    ],
  );

  return (
    <CopilotSessionContext.Provider value={value}>
      <CopilotReadAloudContext.Provider value={readAloud}>
        <CopilotCompletionContext.Provider value={completion}>
          {children}
        </CopilotCompletionContext.Provider>
      </CopilotReadAloudContext.Provider>
    </CopilotSessionContext.Provider>
  );
}

export function useCopilotCompletion(): string {
  return useContext(CopilotCompletionContext);
}

export function useCopilotReadAloud(): ReadAloudHandle {
  return useContext(CopilotReadAloudContext);
}

export function useCopilotSession() {
  const ctx = useContext(CopilotSessionContext);
  if (!ctx) {
    throw new Error(
      "useCopilotSession must be used within CopilotSessionProvider",
    );
  }
  return ctx;
}
