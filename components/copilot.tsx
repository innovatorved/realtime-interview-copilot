"use client";

import { trackAnalyticsEvent } from "@/lib/analytics";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSharedAskChat } from "@/components/AskChatProvider";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import { ContextCard } from "@/components/copilot/ContextCard";
import { OutputCard } from "@/components/copilot/OutputCard";
import { TranscriptionCard } from "@/components/copilot/TranscriptionCard";
import { useInterviewContext } from "@/components/InterviewContextProvider";
import { AlertBanner } from "@/components/shell/AlertBanner";
import { useTab } from "@/components/TabContext";
import {
  useTranscriptionActions,
  useTranscriptionData,
  useTranscriptionSession,
} from "@/components/TranscriptionContext";
import type { GlobalShortcutAction } from "@/electron";
import { useClientReady } from "@/hooks/useClientReady";
import { useAutoAnswer, useCopilotSubmit } from "@/hooks/useCopilotSubmit";
import { GLOBAL_SHORTCUT_DOM_EVENT } from "@/hooks/useGlobalShortcuts";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import { isEditableTarget } from "@/lib/browser-utils";
import { buildContextBlock } from "@/lib/prompt-context";
import { FLAGS, type HistoryData } from "@/lib/types";

interface CopilotProps {
  addInSavedData: (data: HistoryData) => Promise<boolean> | boolean | void;
  isActive?: boolean;
}

export function Copilot({ addInSavedData, isActive = false }: CopilotProps) {
  const isClientReady = useClientReady();
  const { compactMode, setActiveTab } = useTab();
  const {
    profiles,
    activeProfileId,
    profileName,
    company,
    stage,
    interviewNotes,
    resumeText,
    resumeFileName,
    jobDescription,
    setProfileName,
    setCompany,
    setStage,
    setInterviewNotes,
    setJobDescription,
    setResumeParsed,
    clearResume,
    selectProfile,
    createProfile,
    duplicateProfile,
    deleteProfile,
    isLoading: contextLoading,
    isSaving,
    isSwitchingProfile,
    isSynced,
    maxProfiles,
    error: contextError,
  } = useInterviewContext();

  const { transcriptionSegments, hasRestoredTranscript } =
    useTranscriptionData();
  const { sessionState } = useTranscriptionSession();
  const { startSession, clearTranscription, getTranscribedText } =
    useTranscriptionActions();
  const {
    hasCompletion,
    getCompletion,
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
    archiveActiveSession,
  } = useCopilotSession();
  const { messages: askMessages } = useSharedAskChat();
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
    setCompletion,
    isLoading,
    activeFlag,
    error,
    errorKind,
    setError,
    generate,
    submit,
    submitQuestion,
    stop,
    regenerate,
    canRegenerate,
  } = useCopilotSubmit({
    flag: FLAGS.COPILOT,
    bg: effectiveBg,
    getTranscribedText,
  });

  useAutoAnswer({
    enabled: isActive && !compactMode,
    isBusy: isLoading,
    onTrigger: (question) => void submitQuestion(question, FLAGS.COPILOT),
  });

  const handleAnswerLine = useCallback(
    (lineText: string) => {
      const trimmed = lineText.trim();
      if (!trimmed || isLoading) return;
      setFocusedQuestion(trimmed);
      void submitQuestion(trimmed, FLAGS.COPILOT);
    },
    [isLoading, setFocusedQuestion, submitQuestion],
  );

  const handleSummarize = useCallback(() => {
    if (isLoading && activeFlag === FLAGS.SUMMARIZER) {
      stop();
      return;
    }
    if (isLoading) return;
    void generate(FLAGS.SUMMARIZER);
  }, [activeFlag, generate, isLoading, stop]);

  const formRef = useRef<HTMLFormElement>(null);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (isEditableTarget(event.target, { includeButtons: true })) return;

      if (event.key === "Enter") {
        if ((event.metaKey || event.ctrlKey) && event.shiftKey) {
          event.preventDefault();
          handleSummarize();
          return;
        }
        if (event.altKey || event.shiftKey) return;
        event.preventDefault();
        formRef.current?.dispatchEvent(
          new Event("submit", { cancelable: true, bubbles: true }),
        );
      }
    },
    [handleSummarize],
  );

  useEffect(() => {
    if (!isActive) return;
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown, isActive]);

  useEffect(() => {
    if (compactMode) return;
    const onGlobalAction = (event: Event) => {
      const action = (event as CustomEvent<GlobalShortcutAction>).detail;
      if (action === "generate-answer") {
        if (isLoading && activeFlag !== FLAGS.SUMMARIZER) {
          stop();
        } else if (!isLoading) {
          void generate(FLAGS.COPILOT);
        }
        return;
      }
      if (action === "generate-summary") {
        handleSummarize();
      }
    };
    window.addEventListener(GLOBAL_SHORTCUT_DOM_EVENT, onGlobalAction);
    return () =>
      window.removeEventListener(GLOBAL_SHORTCUT_DOM_EVENT, onGlobalAction);
  }, [activeFlag, compactMode, generate, handleSummarize, isLoading, stop]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    const currentCompletion = getCompletion();
    const activeTurn =
      activeTurnIndex >= 0 ? turns[activeTurnIndex] : undefined;
    const resolvedMode =
      activeTurn?.kind === "summarizer" ? "summarizer" : "copilot";
    const ok = await addInSavedData({
      data: currentCompletion,
      tag: resolvedMode === "copilot" ? "Copilot" : "Summarizer",
    });
    if (ok !== false) {
      trackAnalyticsEvent("completion_saved", {
        mode: resolvedMode,
        completion_length: currentCompletion.length,
      });
      return true;
    }
    return false;
  }, [activeTurnIndex, addInSavedData, getCompletion, turns]);

  const handleToggleAutoAnswer = useCallback(() => {
    setAutoAnswer(!autoAnswer);
  }, [autoAnswer, setAutoAnswer]);

  const handleNewSession = useCallback(() => {
    stop();
    setError(null);
    void archiveActiveSession({ reason: "new-session", scope: "full" });
  }, [archiveActiveSession, setError, stop]);

  const handleClearTranscription = useCallback(() => {
    void archiveActiveSession({
      reason: "clear-transcript",
      scope: "transcript-only",
    });
  }, [archiveActiveSession]);

  const isSummarizing = isLoading && activeFlag === FLAGS.SUMMARIZER;
  const isCopilotGenerating = isLoading && !isSummarizing;
  const activeTurn = activeTurnIndex >= 0 ? turns[activeTurnIndex] : undefined;
  const isSummaryOutput =
    isSummarizing || (activeTurn?.kind === "summarizer" && hasCompletion);

  const hasSessionData =
    transcriptionSegments.length > 0 ||
    hasCompletion ||
    turns.length > 0 ||
    askMessages.length > 0;

  if (!isClientReady) {
    return <CopilotSkeleton />;
  }

  const displayError = error ?? (contextError ? new Error(contextError) : null);
  const isNoInputWarning = Boolean(error && errorKind === "no-input");
  const isStartListeningDisabled = sessionState !== "idle";

  const noInputAction = isNoInputWarning ? (
    <>
      {sessionState !== "live" && (
        <button
          type="button"
          disabled={isStartListeningDisabled}
          onClick={() => void startSession()}
          className="cursor-pointer rounded-full bg-accent px-3 py-1 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {sessionState === "reconnecting"
            ? "Reconnecting…"
            : sessionState === "connecting" || sessionState === "fetching-key"
              ? "Starting…"
              : "Start Listening"}
        </button>
      )}
      <button
        type="button"
        onClick={() => setActiveTab("settings")}
        className="cursor-pointer text-xs text-text-secondary underline underline-offset-4 transition-colors hover:text-text-primary"
      >
        Check Audio
      </button>
    </>
  ) : undefined;

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden px-3 py-3 sm:px-4 sm:py-4">
      <ContextCard
        profiles={profiles}
        activeProfileId={activeProfileId}
        profileName={profileName}
        onProfileNameChange={setProfileName}
        company={company}
        onCompanyChange={setCompany}
        stage={stage}
        onStageChange={setStage}
        interviewNotes={interviewNotes}
        onInterviewNotesChange={setInterviewNotes}
        resumeText={resumeText}
        resumeFileName={resumeFileName}
        jobDescription={jobDescription}
        onJobDescriptionChange={setJobDescription}
        onResumeParsed={setResumeParsed}
        onClearResume={clearResume}
        onSelectProfile={(id) => void selectProfile(id)}
        onCreateProfile={() => void createProfile()}
        onDuplicateProfile={() => void duplicateProfile()}
        onDeleteProfile={(id) => void deleteProfile(id)}
        isSaving={isSaving}
        isLoading={contextLoading}
        isSwitchingProfile={isSwitchingProfile}
        isSynced={isSynced}
        maxProfiles={maxProfiles}
        formRef={formRef}
        activeFlag={activeFlag}
        isLoadingGenerate={isLoading}
        autoAnswer={autoAnswer}
        autoAnswerStatus={autoAnswerStatus}
        onToggleAutoAnswer={handleToggleAutoAnswer}
        onSubmit={submit}
        onStop={stop}
        onNewSession={handleNewSession}
        hasSessionData={hasSessionData}
        hasTranscript={transcriptionSegments.length > 0}
      />

      <div className="relative mt-3 flex min-h-0 flex-1 flex-col gap-0 overflow-hidden rounded-lg border border-border-default bg-transparent md:flex-row">
        {displayError && (
          <AlertBanner
            message={displayError.message}
            variant={isNoInputWarning ? "warning" : "error"}
            onDismiss={error ? () => setError(null) : undefined}
            className={
              isNoInputWarning
                ? "absolute left-1/2 top-2 z-20 w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 rounded-lg backdrop-blur-md shadow-[0_8px_24px_rgba(0,0,0,0.45)] animate-fade-in-scale"
                : "absolute left-1/2 top-2 z-20 max-w-md -translate-x-1/2 rounded-md animate-fade-in-scale"
            }
            action={
              isNoInputWarning ? (
                noInputAction
              ) : canRegenerate && error ? (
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
        <div className="flex min-h-[200px] min-w-0 flex-1 flex-col border-border-default md:max-w-[45%] md:border-r">
          <TranscriptionCard
            transcriptionBoxRef={transcriptionBoxRef}
            segments={transcriptionSegments}
            isRecording={sessionState === "live"}
            onClear={handleClearTranscription}
            onScroll={handleTranscriptScroll}
            showLatest={showLatest}
            onJumpToLatest={scrollToLatest}
            hasRestoredTranscript={hasRestoredTranscript}
            focusedQuestion={focusedQuestion}
            onAnswerLine={handleAnswerLine}
            onSummarize={handleSummarize}
            isSummarizing={isSummarizing}
            summarizeDisabled={isCopilotGenerating}
          />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <OutputCard
            onSave={handleSave}
            focusedQuestion={focusedQuestion}
            isSummary={isSummaryOutput}
            isLoading={isLoading}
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
