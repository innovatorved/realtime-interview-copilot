"use client";

import { trackAnalyticsEvent } from "@/lib/analytics";
import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSharedAskChat } from "@/components/AskChatProvider";
import {
  useCopilotReadAloud,
  useCopilotSession,
} from "@/components/CopilotSessionProvider";
import { ContextCard } from "@/components/copilot/ContextCard";
import { OutputCard } from "@/components/copilot/OutputCard";
import { TranscriptionCard } from "@/components/copilot/TranscriptionCard";
import {
  useInterviewContextSelector,
  useInterviewContextStore,
} from "@/components/InterviewContextProvider";
import { AlertBanner } from "@/components/shell/AlertBanner";
import { PageHeading } from "@/components/shell/PageHeading";
import {
  ResponsiveSplitView,
  type SplitViewPane,
} from "@/components/shell/ResponsiveSplitView";
import { useTab } from "@/components/TabContext";
import { StatusIndicator } from "@/components/ui/status-indicator";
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
import { cn } from "@/lib/utils";

interface CopilotProps {
  addInSavedData: (data: HistoryData) => Promise<boolean> | boolean | void;
  isActive?: boolean;
  onOpenLlmSettings?: () => void;
}

export function Copilot({
  addInSavedData,
  isActive = false,
  onOpenLlmSettings,
}: CopilotProps) {
  const isClientReady = useClientReady();
  const [narrowPane, setNarrowPane] = useState<SplitViewPane>("secondary");
  const { compactMode, setActiveTab } = useTab();
  const interviewStore = useInterviewContextStore();
  const contextLoading = useInterviewContextSelector((s) => s.isLoading);
  const contextError = useInterviewContextSelector((s) => s.error);
  const fetchContext = useInterviewContextSelector((s) => s.fetchContext);
  const clearContextError = useInterviewContextSelector((s) => s.clearError);

  const { finalizedSegments, interimSegments, hasRestoredTranscript } =
    useTranscriptionData();
  const { sessionState } = useTranscriptionSession();
  const {
    startSession,
    reconnectAudio,
    clearTranscription,
    getTranscribedText,
  } = useTranscriptionActions();
  const {
    isSpeaking: isReadAloudSpeaking,
    speak: speakReadAloud,
    stop: stopReadAloud,
  } = useCopilotReadAloud();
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
  const transcriptScrollTrigger = `${finalizedSegments.length}:${interimSegments.system?.text ?? ""}:${interimSegments.mic?.text ?? ""}`;
  const {
    ref: transcriptionBoxRef,
    showLatest,
    handleScroll: handleTranscriptScroll,
    scrollToLatest,
  } = useStickToBottom(transcriptScrollTrigger);

  const getEffectiveBg = useCallback(() => {
    const { interviewNotes, resumeText, jobDescription, supportingDocs } =
      interviewStore.getSnapshot();
    return buildContextBlock({
      existingBg: interviewNotes,
      resumeText,
      jobDescription,
      supportingDocs,
    });
  }, [interviewStore]);

  const {
    setCompletion,
    isLoading,
    isRegenerating,
    activeFlag,
    error,
    errorKind,
    setError,
    generate,
    submit,
    submitQuestion,
    refine,
    stop,
    regenerate,
    canRegenerate,
  } = useCopilotSubmit({
    flag: FLAGS.COPILOT,
    getBg: getEffectiveBg,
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
      setNarrowPane("secondary");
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
    setNarrowPane("secondary");
    void generate(FLAGS.SUMMARIZER);
  }, [activeFlag, generate, isLoading, stop]);

  const handleSubmit = useCallback(
    (e: React.SubmitEvent<HTMLFormElement>) => {
      setNarrowPane("secondary");
      submit(e);
    },
    [submit],
  );

  const formRef = useRef<HTMLFormElement>(null);

  const handleKeyDown = useCallback((event: KeyboardEvent) => {
    if (isEditableTarget(event.target, { includeButtons: true })) return;

    if (event.key === "Enter") {
      if (event.altKey || event.shiftKey) return;
      event.preventDefault();
      formRef.current?.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true }),
      );
    }
  }, []);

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
        return;
      }
      if (action === "toggle-read-aloud") {
        if (isReadAloudSpeaking) {
          stopReadAloud();
        } else if (isActive) {
          const text = getCompletion();
          if (text.trim()) {
            speakReadAloud(text);
          }
        }
      }
    };
    window.addEventListener(GLOBAL_SHORTCUT_DOM_EVENT, onGlobalAction);
    return () =>
      window.removeEventListener(GLOBAL_SHORTCUT_DOM_EVENT, onGlobalAction);
  }, [
    activeFlag,
    compactMode,
    generate,
    getCompletion,
    handleSummarize,
    isActive,
    isLoading,
    isReadAloudSpeaking,
    speakReadAloud,
    stop,
    stopReadAloud,
  ]);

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

  const handleDismissError = useCallback(() => {
    setError(null);
    clearContextError();
  }, [clearContextError, setError]);

  const isSummarizing = isLoading && activeFlag === FLAGS.SUMMARIZER;
  const isCopilotGenerating = isLoading && !isSummarizing;
  const activeTurn = activeTurnIndex >= 0 ? turns[activeTurnIndex] : undefined;
  const isSummaryOutput =
    isSummarizing || (activeTurn?.kind === "summarizer" && hasCompletion);

  const hasTranscript =
    finalizedSegments.length > 0 ||
    interimSegments.system !== null ||
    interimSegments.mic !== null;

  const hasSessionData =
    hasTranscript ||
    hasCompletion ||
    turns.length > 0 ||
    askMessages.length > 0;

  if (!isClientReady) {
    return <CopilotSkeleton />;
  }

  const displayError = error ?? (contextError ? new Error(contextError) : null);
  const isNoInputWarning = Boolean(error && errorKind === "no-input");
  const isStartListeningDisabled =
    sessionState !== "idle" && sessionState !== "paused";

  const noInputAction = isNoInputWarning ? (
    <>
      {sessionState !== "live" && (
        <button
          type="button"
          disabled={isStartListeningDisabled}
          onClick={() =>
            void (sessionState === "paused" ? reconnectAudio() : startSession())
          }
          className="cursor-pointer rounded-full bg-accent px-3 py-1 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {sessionState === "paused"
            ? "Reconnect Audio"
            : sessionState === "reconnecting"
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
    <div className="flex min-h-0 w-full flex-1 flex-col px-3 py-3 sm:px-4 sm:py-4 md:h-full md:overflow-hidden">
      <PageHeading srOnly>Copilot</PageHeading>
      {displayError && (
        <AlertBanner
          message={displayError.message}
          variant={isNoInputWarning ? "warning" : "error"}
          onDismiss={handleDismissError}
          className="mb-3 w-full shrink-0 rounded-lg animate-fade-in-scale"
          action={
            isNoInputWarning ? (
              noInputAction
            ) : canRegenerate && error ? (
              <button
                type="button"
                className="rounded-md border border-destructive/30 bg-destructive/15 px-2.5 py-1 text-xs font-medium text-destructive transition-colors hover:bg-destructive/25 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => void regenerate()}
              >
                Retry
              </button>
            ) : !error && contextError ? (
              <button
                type="button"
                className="rounded-md border border-destructive/30 bg-destructive/15 px-2.5 py-1 text-xs font-medium text-destructive transition-colors hover:bg-destructive/25 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                disabled={contextLoading}
                onClick={() => void fetchContext()}
              >
                Retry
              </button>
            ) : undefined
          }
        />
      )}
      <ContextCard
        formRef={formRef}
        activeFlag={activeFlag}
        isLoadingGenerate={isLoading}
        autoAnswer={autoAnswer}
        autoAnswerStatus={autoAnswerStatus}
        onToggleAutoAnswer={handleToggleAutoAnswer}
        onSubmit={handleSubmit}
        onStop={stop}
        onNewSession={handleNewSession}
        onOpenLlmSettings={
          onOpenLlmSettings ?? (() => setActiveTab("settings"))
        }
        hasSessionData={hasSessionData}
        hasTranscript={hasTranscript}
      />

      <ResponsiveSplitView
        mode="switcher"
        activePane={narrowPane}
        onActivePaneChange={setNarrowPane}
        switcherAriaLabel="Copilot workspace pane"
        primaryLabel="Live transcript"
        secondaryLabel="Answer"
        primaryTabIcon={
          <StatusIndicator
            variant={sessionState === "live" ? "recording" : "off"}
            size="xs"
            pulse={sessionState === "live" ? "recording" : "none"}
            decorative
          />
        }
        secondaryTabIcon={
          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden />
        }
        className="mt-3"
        panesClassName="rounded-lg border border-border-default bg-transparent"
        primaryClassName="border-border-default md:max-w-[45%] md:border-r"
        primaryPane={
          <TranscriptionCard
            transcriptionBoxRef={transcriptionBoxRef}
            segments={finalizedSegments}
            interimSegments={interimSegments}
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
            onTryMockInterview={() => setActiveTab("mock")}
          />
        }
        secondaryPane={
          <OutputCard
            onSave={handleSave}
            focusedQuestion={focusedQuestion}
            isSummary={isSummaryOutput}
            isLoading={isLoading}
            isRegenerating={isRegenerating}
            isInterrupted={
              Boolean(error && errorKind !== "no-input") && hasCompletion
            }
            isIncompleteTurn={!isLoading && Boolean(activeTurn?.incomplete)}
            turnsCount={turns.length}
            activeTurnIndex={activeTurnIndex}
            canGoPrevTurn={canGoPrevTurn}
            canGoNextTurn={canGoNextTurn}
            onPrevTurn={goPrevTurn}
            onNextTurn={goNextTurn}
            onTryMockInterview={() => setActiveTab("mock")}
            onRefine={(preset) => {
              setNarrowPane("secondary");
              void refine(preset);
            }}
            onRegenerate={() => {
              setNarrowPane("secondary");
              void regenerate();
            }}
            canRegenerate={canRegenerate}
          />
        }
      />
    </div>
  );
}

function CopilotSkeleton() {
  return (
    <div className="space-y-3 p-4">
      <PageHeading srOnly>Copilot</PageHeading>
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
