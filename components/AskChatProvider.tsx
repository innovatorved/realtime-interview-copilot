"use client";

/**
 * Single Ask AI conversation shared by the full Ask tab and compact drawer.
 * Reads live interview transcript + recent Copilot Q&A turns on demand at
 * send time so side-questions and coding screenshots always have full
 * awareness of the ongoing interview.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import { useOptionalInterviewContextStore } from "@/components/InterviewContextProvider";
import { useTranscriptionActions } from "@/components/TranscriptionContext";
import { useAskChat, type UseAskChatHandle } from "@/hooks/useAskChat";
import { APP_SESSION_KEYS } from "@/lib/app-session-storage";
import { buildAskLiveContext } from "@/lib/interview-memory";
import { buildContextBlock } from "@/lib/prompt-context";

const ASK_AI_BACKGROUND =
  "Candidate interview-prep context below (notes, resume, job description). Use it whenever relevant to the user's question.";

const AskChatContext = createContext<UseAskChatHandle | null>(null);

export function AskChatProvider({ children }: { children: ReactNode }) {
  const interviewStore = useOptionalInterviewContextStore();
  const { getTranscriptionSegments } = useTranscriptionActions();
  const { turns, registerAskChatBridge } = useCopilotSession();

  const turnsRef = useRef(turns);
  turnsRef.current = turns;

  const getBackground = useCallback(() => {
    const snap = interviewStore?.getSnapshot();
    const interviewNotes = snap?.interviewNotes ?? "";
    const resumeText = snap?.resumeText ?? null;
    const jobDescription = snap?.jobDescription ?? "";
    const supportingDocs = snap?.supportingDocs ?? [];
    return buildContextBlock({
      existingBg: [ASK_AI_BACKGROUND, interviewNotes.trim()]
        .filter(Boolean)
        .join("\n\n"),
      resumeText,
      jobDescription,
      supportingDocs,
    });
  }, [interviewStore]);

  const getLiveContext = useCallback(
    (maxTokens?: number) =>
      buildAskLiveContext(
        getTranscriptionSegments(),
        turnsRef.current,
        maxTokens,
      ),
    [getTranscriptionSegments],
  );

  const chat = useAskChat({
    storageKey: APP_SESSION_KEYS.askChat,
    getBackground,
    getLiveContext,
    sendCap: 16,
  });

  const messagesRef = useRef(chat.messages);
  messagesRef.current = chat.messages;
  const restoreMessagesRef = useRef(chat.restoreMessages);
  restoreMessagesRef.current = chat.restoreMessages;
  const resetRef = useRef(chat.reset);
  resetRef.current = chat.reset;

  useEffect(() => {
    registerAskChatBridge({
      getMessages: () =>
        messagesRef.current.map(({ pending: _pending, ...rest }) => rest),
      restoreMessages: (msgs) => restoreMessagesRef.current(msgs),
      reset: () => resetRef.current(),
    });
    return () => registerAskChatBridge(null);
  }, [registerAskChatBridge]);

  return (
    <AskChatContext.Provider value={chat}>{children}</AskChatContext.Provider>
  );
}

export function useSharedAskChat() {
  const ctx = useContext(AskChatContext);
  if (!ctx) {
    throw new Error("useSharedAskChat must be used within AskChatProvider");
  }
  return ctx;
}
