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
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import { useInterviewContext } from "@/components/InterviewContextProvider";
import { useTranscriptionActions } from "@/components/TranscriptionContext";
import { useAskChat, type UseAskChatHandle } from "@/hooks/useAskChat";
import { APP_SESSION_KEYS } from "@/lib/app-session-storage";
import { buildAskLiveContext } from "@/lib/interview-memory";
import { buildContextBlock } from "@/lib/prompt-context";

const ASK_AI_BACKGROUND =
  "Candidate interview-prep context below (notes, resume, job description). Use it whenever relevant to the user's question.";

const AskChatContext = createContext<UseAskChatHandle | null>(null);

export function AskChatProvider({ children }: { children: ReactNode }) {
  const { interviewNotes, resumeText, jobDescription } = useInterviewContext();
  const { getTranscriptionSegments } = useTranscriptionActions();
  const { turns } = useCopilotSession();

  const turnsRef = useRef(turns);
  turnsRef.current = turns;

  const background = useMemo(
    () =>
      buildContextBlock({
        existingBg: [ASK_AI_BACKGROUND, interviewNotes.trim()]
          .filter(Boolean)
          .join("\n\n"),
        resumeText,
        jobDescription,
      }),
    [interviewNotes, resumeText, jobDescription],
  );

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
    background,
    getLiveContext,
    sendCap: 16,
  });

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
