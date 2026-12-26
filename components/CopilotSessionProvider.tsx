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
  loadPersistedTurns,
  persistTurns,
  type CopilotTurn,
} from "@/lib/interview-memory";
import { FLAGS } from "@/lib/types";
import {
  createAndStoreAiSessionId,
  getOrCreateAiSessionId,
} from "@/lib/ai-observability";
import { useTranscription } from "@/components/TranscriptionContext";

export type AutoAnswerStatus = "off" | "listening" | "speaking" | "thinking";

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
  const [ready, setReady] = useState(false);

  const { isSpeaking } = useTranscription();
  const turnsRef = useRef<CopilotTurn[]>(turns);
  turnsRef.current = turns;
  const activeTurnIndexRef = useRef(activeTurnIndex);
  activeTurnIndexRef.current = activeTurnIndex;
  const completionRef = useRef(completion);
  completionRef.current = completion;
  const getCompletion = useCallback(() => completionRef.current, []);
  const clearedBeforeHydrateRef = useRef(false);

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
