"use client";

import posthog from "posthog-js";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSharedAskChat } from "@/components/AskChatProvider";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import { ContextCard } from "@/components/copilot/ContextCard";
import { OutputCard } from "@/components/copilot/OutputCard";
import { TranscriptionCard } from "@/components/copilot/TranscriptionCard";
import { useInterviewContext } from "@/components/InterviewContextProvider";
import { AlertBanner } from "@/components/shell/AlertBanner";
import { useTab } from "@/components/TabContext";
import { useTranscription } from "@/components/TranscriptionContext";
import { useClientReady } from "@/hooks/useClientReady";
import { useCopilotSubmit } from "@/hooks/useCopilotSubmit";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import { authClient } from "@/lib/auth-client";
import {
  detectInterviewQuestion,
  extractFocusQuestion,
  isSameInterviewQuestion,
} from "@/lib/interview-memory";
import { buildContextBlock } from "@/lib/prompt-context";
import { trackEvent } from "@/lib/session-tracking";
import { FLAGS, type HistoryData } from "@/lib/types";

interface CopilotProps {
  addInSavedData: (data: HistoryData) => void;
  isActive?: boolean;
}

export function Copilot({ addInSavedData, isActive = false }: CopilotProps) {
  const isClientReady = useClientReady();
  const { data: session } = authClient.useSession();
  const { compactMode } = useTab();
  const {
    interviewNotes,
    resumeText,
    resumeFileName,
    jobDescription,
    setInterviewNotes,
    setJobDescription,
    setResumeParsed,
    clearResume,
    isLoading: contextLoading,
    isSaving,
    error: contextError,
  } = useInterviewContext();

  const {
    transcriptionSegments,
    clearTranscription,
    getTranscribedText,
    hasRestoredTranscript,
    utteranceSeq,
    answerCursorIndex,
  } = useTranscription();
  const {
    flag,
    setFlag,
    autoAnswer,
    setAutoAnswer,
    autoAnswerStatus,
    focusedQuestion,
    setFocusedQuestion,
    turns,
    activeTurnIndex,
    canGoPrevTurn,
    canGoNextTurn,
    goPrevTurn,
    goNextTurn,
    clearTurns,
  } = useCopilotSession();
  const { reset: resetAskChat, messages: askMessages } = useSharedAskChat();
  const {
    ref: transcriptionBoxRef,
    showLatest,
    handleScroll: handleTranscriptScroll,
    scrollToLatest,
  } = useStickToBottom(transcriptionSegments);

  const effectiveBg = useMemo(
    () =>
      buildContextBlock({
        existingBg: interviewNotes,
        resumeText,
        jobDescription,
      }),
    [interviewNotes, resumeText, jobDescription],
  );

  const {
    completion,
    setCompletion,
    isLoading,
    error,
    setError,
    submit,
    submitQuestion,
    stop,
    regenerate,
    canRegenerate,
  } = useCopilotSubmit({
    flag,
    bg: effectiveBg,
    getTranscribedText,
  });

  const lastAutoAnsweredSeqRef = useRef<number>(utteranceSeq);

  useEffect(() => {
    if (!isActive || compactMode) {
      lastAutoAnsweredSeqRef.current = utteranceSeq;
      return;
    }
    if (utteranceSeq <= lastAutoAnsweredSeqRef.current) return;
    lastAutoAnsweredSeqRef.current = utteranceSeq;

    if (!autoAnswer || isLoading || flag !== FLAGS.COPILOT) return;
    const question = extractFocusQuestion(
      transcriptionSegments,
      answerCursorIndex,
    );
    if (!question || !detectInterviewQuestion(question)) return;
    const lastQaTurn = [...turns]
      .reverse()
      .find((t) => t.kind !== "summarizer");
    if (
      lastQaTurn &&
      Date.now() - lastQaTurn.createdAt < 15_000 &&
      isSameInterviewQuestion(lastQaTurn.question, question)
    ) {
      return;
    }
    void submitQuestion(question);
  }, [
    answerCursorIndex,
    autoAnswer,
    compactMode,
    flag,
    isActive,
    isLoading,
    submitQuestion,
    transcriptionSegments,
    turns,
    utteranceSeq,
  ]);

  const handleAnswerLine = useCallback(
    (lineText: string) => {
      const trimmed = lineText.trim();
      if (!trimmed || isLoading) return;
      setFocusedQuestion(trimmed);
      void submitQuestion(trimmed);
    },
    [isLoading, setFocusedQuestion, submitQuestion],
  );

  const handleFlag = useCallback(
    (checked: boolean) => {
      if (!checked) {
        setFlag(FLAGS.SUMMARIZER);
        posthog.capture("mode_switched", {
          mode: "summarizer",
          previous_mode: "copilot",
        });
        trackEvent("mode_switched", {
          metadata: { mode: "summarizer", previous_mode: "copilot" },
        });
      } else {
        setFlag(FLAGS.COPILOT);
        posthog.capture("mode_switched", {
          mode: "copilot",
          previous_mode: "summarizer",
        });
        trackEvent("mode_switched", {
          metadata: { mode: "copilot", previous_mode: "summarizer" },
        });
      }
    },
    [setFlag],
  );

  const formRef = useRef<HTMLFormElement>(null);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const isInteractive =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON" ||
          target.tagName === "A" ||
          target.isContentEditable);
      if (isInteractive) return;

      switch (event.key.toLowerCase()) {
        case "enter":
          event.preventDefault();
          formRef.current?.dispatchEvent(
            new Event("submit", { cancelable: true, bubbles: true }),
          );
          break;
        case "s":
          event.preventDefault();
          setFlag(FLAGS.SUMMARIZER);
          break;
        case "c":
          event.preventDefault();
          setFlag(FLAGS.COPILOT);
          break;
      }
    },
    [setFlag],
  );

  useEffect(() => {
    if (!isActive) return;
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown, isActive]);

  const handleSave = () => {
    addInSavedData({
      createdAt: new Date().toISOString(),
      data: completion,
      tag: flag === FLAGS.COPILOT ? "Copilot" : "Summarizer",
    });
    posthog.capture("completion_saved", {
      mode: flag === FLAGS.COPILOT ? "copilot" : "summarizer",
      completion_length: completion.length,
    });
    trackEvent("completion_saved", {
      metadata: {
        mode: flag === FLAGS.COPILOT ? "copilot" : "summarizer",
        completion_length: completion.length,
      },
    });
  };

  const handleNewSession = useCallback(() => {
    stop();
    clearTranscription();
    setCompletion("");
    setError(null);
    clearTurns();
    resetAskChat();
    setFlag(FLAGS.COPILOT);
  }, [
    clearTranscription,
    clearTurns,
    resetAskChat,
    setCompletion,
    setError,
    setFlag,
    stop,
  ]);

  const hasSessionData =
    transcriptionSegments.length > 0 ||
    completion.length > 0 ||
    turns.length > 0 ||
    askMessages.length > 0;

  useEffect(() => {
    if (!isActive || compactMode) return;
    if (typeof window !== "undefined" && window.electronAPI && session) {
      window.electronAPI.windowSetSize(1180, 640);
    }
  }, [session, isActive, compactMode]);

  if (!isClientReady) {
    return <CopilotSkeleton />;
  }

  const displayError = error ?? (contextError ? new Error(contextError) : null);

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden px-3 py-3 sm:px-4 sm:py-4">
      {displayError && (
        <AlertBanner
          message={displayError.message}
          className="fixed left-1/2 top-12 z-[60] max-w-md -translate-x-1/2 rounded-md animate-fade-in-scale"
          action={
            canRegenerate && error ? (
              <button
                type="button"
                className="underline underline-offset-2"
                onClick={() => void regenerate()}
              >
                Retry
              </button>
            ) : undefined
          }
        />
      )}

      <ContextCard
        interviewNotes={interviewNotes}
        onInterviewNotesChange={setInterviewNotes}
        resumeText={resumeText}
        resumeFileName={resumeFileName}
        jobDescription={jobDescription}
        onJobDescriptionChange={setJobDescription}
        onResumeParsed={setResumeParsed}
        onClearResume={clearResume}
        isSaving={isSaving}
        isLoading={contextLoading}
        formRef={formRef}
        flag={flag}
        isLoadingGenerate={isLoading}
        onFlagChange={handleFlag}
        autoAnswer={autoAnswer}
        autoAnswerStatus={autoAnswerStatus}
        onToggleAutoAnswer={() => setAutoAnswer(!autoAnswer)}
        onSubmit={submit}
        onStop={stop}
        onNewSession={handleNewSession}
        hasSessionData={hasSessionData}
      />

      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-0 overflow-hidden rounded-lg border border-border-default bg-transparent md:flex-row">
        <div className="flex min-h-[200px] min-w-0 flex-1 flex-col border-border-default md:max-w-[45%] md:border-r">
          <TranscriptionCard
            transcriptionBoxRef={transcriptionBoxRef}
            segments={transcriptionSegments}
            onClear={clearTranscription}
            onScroll={handleTranscriptScroll}
            showLatest={showLatest}
            onJumpToLatest={scrollToLatest}
            hasRestoredTranscript={hasRestoredTranscript}
            focusedQuestion={focusedQuestion}
            onAnswerLine={handleAnswerLine}
          />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <OutputCard
            completion={completion}
            onSave={handleSave}
            focusedQuestion={focusedQuestion}
            turnsCount={turns.length}
            activeTurnIndex={activeTurnIndex}
            canGoPrevTurn={canGoPrevTurn}
            canGoNextTurn={canGoNextTurn}
            onPrevTurn={goPrevTurn}
            onNextTurn={goNextTurn}
          />
        </div>
      </div>
    </div>
  );
}

function CopilotSkeleton() {
  return (
    <div className="space-y-3 p-4">
      <div className="surface-panel h-24 animate-skeleton" />
      <div className="mt-3 flex min-h-[320px] gap-0 overflow-hidden rounded-lg border border-border-default bg-transparent">
        <div className="min-h-0 flex-1 border-r border-border-default p-4">
          <div className="mb-3 h-3 w-32 animate-skeleton rounded" />
          <div className="h-full min-h-[200px] animate-skeleton rounded-md" />
        </div>
        <div className="min-h-0 flex-1 p-4">
          <div className="mb-3 h-3 w-20 animate-skeleton rounded" />
          <div className="h-full min-h-[200px] animate-skeleton rounded-md" />
        </div>
      </div>
    </div>
  );
}
