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
  clearPersistedTurns,
  createSessionSnapshot,
  createUndoRollbackManager,
  deleteArchivedSession,
  hasSessionSnapshotData,
  loadArchivedSessions,
  loadPersistedTurns,
  persistTurns,
  saveArchivedSession,
  SESSION_UNDO_WINDOW_MS,
  updateArchivedSession,
  type ArchivedAskMessage,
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
  useTranscriptionData,
  useTranscriptionSpeaking,
} from "@/components/TranscriptionContext";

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

type CopilotSessionValue = {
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
  archivedSessions: ArchivedSessionSnapshot[];
  pendingUndo: PendingUndoRecord | null;
  archiveActiveSession: (
    options?: ArchiveActiveSessionOptions,
  ) => Promise<ArchivedSessionSnapshot | null>;
  restoreSessionSnapshot: (
    snapshot: ArchivedSessionSnapshot,
  ) => Promise<ArchivedSessionSnapshot | null>;
  undoLastReset: () => Promise<boolean>;
  dismissUndo: () => void;
  updateSessionDebrief: (
    sessionId: string,
    debrief: SessionDebrief | null,
  ) => Promise<void>;
  deleteSessionArchive: (sessionId: string) => Promise<void>;
  registerAskChatBridge: (bridge: AskChatBridge | null) => void;
};

const CopilotSessionContext = createContext<CopilotSessionValue | null>(null);
const CopilotCompletionContext = createContext<string>("");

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
    ArchivedSessionSnapshot[]
  >([]);
  const [pendingUndo, setPendingUndo] = useState<PendingUndoRecord | null>(
    null,
  );
  const [ready, setReady] = useState(false);

  const { isSpeaking } = useTranscriptionSpeaking();
  const { answerCursorIndex } = useTranscriptionData();
  const { getTranscriptionSegments, clearTranscription, restoreSegments } =
    useTranscriptionActions();
  const turnsRef = useRef<CopilotTurn[]>(turns);
  turnsRef.current = turns;
  const activeTurnIndexRef = useRef(activeTurnIndex);
  activeTurnIndexRef.current = activeTurnIndex;
  const completionRef = useRef(completion);
  completionRef.current = completion;
  const focusedQuestionRef = useRef(focusedQuestion);
  focusedQuestionRef.current = focusedQuestion;
  const answerCursorIndexRef = useRef(answerCursorIndex);
  answerCursorIndexRef.current = answerCursorIndex;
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

    void loadArchivedSessions().then((loadedSessions) => {
      setArchivedSessions(loadedSessions);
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
  }, []);

  const clearTurns = useCallback(() => {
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

  const registerAskChatBridge = useCallback((bridge: AskChatBridge | null) => {
    askChatBridgeRef.current = bridge;
  }, []);

  const applySessionSnapshot = useCallback(
    (snapshot: ArchivedSessionSnapshot) => {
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
      const currentCursor = answerCursorIndexRef.current;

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
        setArchivedSessions(saveResult.sessions);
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
    [applySessionSnapshot, getTranscriptionSegments, getUndoManager],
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
      const currentCursor = answerCursorIndexRef.current;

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
        setArchivedSessions(saveResult.sessions);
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
    [clearTranscription, clearTurns, getTranscriptionSegments, getUndoManager],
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
      if (res.ok) {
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

  const updateSessionDebrief = useCallback(
    async (sessionId: string, debrief: SessionDebrief | null) => {
      setArchivedSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, debrief } : s)),
      );
      const res = await updateArchivedSession(sessionId, { debrief });
      if (res.ok) {
        setArchivedSessions(res.sessions);
      }
    },
    [],
  );

  const deleteSessionArchive = useCallback(async (sessionId: string) => {
    setArchivedSessions((prev) => prev.filter((s) => s.id !== sessionId));
    const res = await deleteArchivedSession(sessionId);
    if (res.ok) {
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
      pendingUndo,
      archiveActiveSession,
      restoreSessionSnapshot,
      undoLastReset,
      dismissUndo,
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
      pendingUndo,
      archiveActiveSession,
      restoreSessionSnapshot,
      undoLastReset,
      dismissUndo,
      updateSessionDebrief,
      deleteSessionArchive,
      registerAskChatBridge,
    ],
  );

  return (
    <CopilotSessionContext.Provider value={value}>
      <CopilotCompletionContext.Provider value={completion}>
        {children}
      </CopilotCompletionContext.Provider>
    </CopilotSessionContext.Provider>
  );
}

export function useCopilotCompletion(): string {
  return useContext(CopilotCompletionContext);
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
