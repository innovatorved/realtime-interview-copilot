"use client";

import { X } from "lucide-react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAppBackdrop } from "@/components/AppBackdropContext";
import { useSharedAskChat } from "@/components/AskChatProvider";
import {
  NO_SCREENSHOTS_QUEUED_MESSAGE,
  ScreenshotClearNotice,
  useScreenshotClearNotice,
} from "@/components/ask/ScreenshotClearNotice";
import { useAskAttachments } from "@/components/ask/useAskAttachments";
import { useAskKeyboard } from "@/components/ask/useAskKeyboard";
import {
  useCopilotReadAloud,
  useCopilotSession,
} from "@/components/CopilotSessionProvider";
import { ModelStyleTray } from "@/components/copilot/ModelStyleTray";
import {
  useInterviewContextSelector,
  useInterviewContextStore,
} from "@/components/InterviewContextProvider";
import { AlertBanner } from "@/components/shell/AlertBanner";
import { PageHeading } from "@/components/shell/PageHeading";
import { useTab } from "@/components/TabContext";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import {
  useHasTranscript,
  useTranscriptionActions,
  useTranscriptionSession,
} from "@/components/TranscriptionContext";
import { useAskMic } from "@/hooks/useAskMic";
import { useAutoAnswer, useCopilotSubmit } from "@/hooks/useCopilotSubmit";
import { GLOBAL_SHORTCUT_DOM_EVENT } from "@/hooks/useGlobalShortcuts";
import { useStealthLock } from "@/hooks/useStealthLock";
import type { GlobalShortcutAction } from "@/electron";
import {
  type CompactLayoutState,
  resolveCompactHeight,
} from "@/hooks/useCompactWindowSize";
import { useLiveModelStyle } from "@/hooks/useLiveModelStyle";
import { useMicPushToTalk } from "@/hooks/useMicPushToTalk";
import { isSettingsRelatedError } from "@/lib/api-errors";
import {
  formatAskThreadForNote,
  hasSaveableAskAnswer,
} from "@/lib/ask-thread-format";
import { authClient } from "@/lib/auth-client";
import { isEditableTarget } from "@/lib/browser-utils";
import { MAX_IMAGES } from "@/lib/constant";
import { buildContextBlock, hasAttachedContext } from "@/lib/prompt-context";
import type { RefinementPreset } from "@/lib/refinement-presets";
import { sessionDisplayName } from "@/lib/session-display";
import { FLAGS, type HistoryData } from "@/lib/types";
import {
  DEFAULT_SCREENSHOT_INTENT_ID,
  getScreenshotIntentPreset,
  type ScreenshotIntentId,
} from "@/lib/vision-screenshot";
import { overlayErrorBlock } from "./compact/compactTextStyles";
import { CompactAskComposer } from "./compact/CompactAskComposer";
import { CompactContextDrawer } from "./compact/CompactContextDrawer";
import { CompactLiveTranscript } from "./compact/CompactLiveTranscript";
import { CompactToolbar } from "./compact/CompactToolbar";
import { OutputPanel } from "./compact/OutputPanel";

export type TopErrorSource =
  | "stt"
  | "saveNote"
  | "capture"
  | "notes"
  | "export"
  | null;

interface CompactCopilotProps {
  addInSavedData: (data: HistoryData) => Promise<boolean> | boolean | void;
  onExitCompact?: () => void;
  onCompactHeightChange?: (height: number) => void;
  topError?: string | null;
  topErrorSource?: TopErrorSource;
  onDismissTopError?: () => void;
  onOpenSettings?: () => void;
}

export function CompactCopilot({
  addInSavedData,
  onExitCompact,
  onCompactHeightChange,
  topError,
  topErrorSource = null,
  onDismissTopError,
  onOpenSettings,
}: CompactCopilotProps) {
  const { compactMode, setActiveTab } = useTab();
  const { isElectron } = useAppBackdrop();
  const { isStealth, isStealthRef } = useStealthLock();
  const announce = useLiveAnnouncement();
  const {
    notice: screenshotClearNotice,
    showNotice: showScreenshotClearNotice,
    clearNotice: clearScreenshotClearNotice,
  } = useScreenshotClearNotice();
  const interviewStore = useInterviewContextStore();
  const profileName = useInterviewContextSelector((s) => s.profileName);
  const contextAttached = useInterviewContextSelector((s) =>
    hasAttachedContext({
      resumeText: s.resumeText,
      jobDescription: s.jobDescription,
      supportingDocs: s.supportingDocs,
    }),
  );
  const { sessionState, errorMessage: sttError } = useTranscriptionSession();
  const hasTranscript = useHasTranscript();
  const {
    startSession,
    reconnectAudio,
    dismissError: dismissSttError,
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
    setCompletion,
    flag: sessionFlag,
    setFlag: setSessionFlag,
    outputMode,
    setOutputMode,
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
    pendingUndo,
  } = useCopilotSession();
  const [askMode, setAskMode] = useState<boolean>(false);
  const [askInput, setAskInput] = useState<string>("");
  const [screenshotIntent, setScreenshotIntent] = useState<ScreenshotIntentId>(
    DEFAULT_SCREENSHOT_INTENT_ID,
  );
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [showContext, setShowContext] = useState<boolean>(false);
  const [showStyleTray, setShowStyleTray] = useState<boolean>(false);
  const [outputCollapsed, setOutputCollapsed] = useState<boolean>(false);
  const {
    savedProviders,
    activeProviderId,
    activeModelLabel,
    preferences,
    switchingProviderId,
    providerError,
    selectProvider,
    updatePreferences,
  } = useLiveModelStyle();
  const [transcriptCollapsed, setTranscriptCollapsed] =
    useState<boolean>(false);
  const [expandedAlertMessage, setExpandedAlertMessage] = useState<
    string | null
  >(null);
  const { data: session } = authClient.useSession();
  const askInputRef = useRef<HTMLInputElement | null>(null);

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

  // Captured prefix for mic dictation — see QuestionAssistant for rationale.
  const micPrefixRef = useRef<string>("");

  const openAskDrawer = useCallback(() => setAskMode(true), []);

  const {
    attachedImages,
    isCapturing,
    removeImageAt,
    clearAttachedImages,
    captureScreen: handleCaptureScreen,
  } = useAskAttachments({
    bridgeEnabled: compactMode,
    inputRef: askInputRef,
    surface: "compact",
    onAttach: openAskDrawer,
    onError: setCaptureError,
  });

  // Multi-turn Ask AI chat. The hook persists messages to sessionStorage
  // under the key passed in, so toggling compact ↔ full mode keeps the
  // conversation visible (matches the existing `completion` UX for the
  // transcript-driven flows). Distinct from `completion` so a Copilot/
  // Summarizer run doesn't blow away the chat thread.
  const chat = useSharedAskChat();
  const {
    send,
    messages: chatMessages,
    isStreaming: chatIsStreaming,
    abort: chatAbort,
    reset: chatReset,
    error: chatError,
    clearError: chatClearError,
    regenerate: chatRegenerate,
    canRegenerate: chatCanRegenerate,
  } = chat;

  const {
    isLoading,
    isRegenerating,
    activeFlag,
    error: generateError,
    errorKind: generateErrorKind,
    setError: setGenerateError,
    generate,
    submitQuestion,
    refine: generateRefine,
    stop: abortGeneration,
    regenerate: generateRegenerate,
    canRegenerate: generateCanRegenerate,
  } = useCopilotSubmit({
    flag: sessionFlag,
    getBg: getEffectiveBg,
    getTranscribedText,
    surface: "compact",
    onStart: (runFlag) => {
      setSessionFlag(runFlag);
      setOutputCollapsed(false);
      setOutputMode("transcript");
    },
  });

  const error = captureError ?? generateError?.message ?? null;
  const setError = useCallback(
    (msg: string | null) => {
      setCaptureError(msg);
      if (msg === null) setGenerateError(null);
    },
    [setGenerateError],
  );

  const stop = abortGeneration;

  const handleGenerate = useCallback(
    (flag: FLAGS) => {
      setAskMode(false);
      setOutputCollapsed(false);
      void generate(flag);
    },
    [generate],
  );

  const handleAnswerLine = useCallback(
    (lineText: string) => {
      const trimmed = lineText.trim();
      if (!trimmed || isLoading) return;
      setAskMode(false);
      setFocusedQuestion(trimmed);
      void submitQuestion(trimmed, FLAGS.COPILOT);
    },
    [isLoading, setFocusedQuestion, submitQuestion],
  );

  useAutoAnswer({
    enabled: compactMode,
    isBusy: isLoading || chatIsStreaming || askMode,
    onTrigger: (question) => {
      setAskMode(false);
      void submitQuestion(question, FLAGS.COPILOT);
    },
  });

  const submitAskInput = useCallback(
    async (textOverride?: string) => {
      if (isLoading) return;
      if (chatIsStreaming) return;
      const raw = textOverride ?? askInput;
      if (!raw.trim() && attachedImages.length === 0) return;

      const text =
        raw.trim() || getScreenshotIntentPreset(screenshotIntent).prompt;
      const imagesSnapshot =
        attachedImages.length > 0 ? [...attachedImages] : undefined;

      setOutputMode("chat");
      setOutputCollapsed(false);
      setAskInput("");
      clearAttachedImages();
      micPrefixRef.current = "";
      trackAnalyticsEvent("question_asked", {
        question_length: text.length,
        has_image: !!imagesSnapshot,
        image_count: imagesSnapshot?.length ?? 0,
        surface: "compact",
        chat_turn: Math.floor(chatMessages.length / 2) + 1,
        is_follow_up: chatMessages.length > 0,
      });
      void send({ text, images: imagesSnapshot });
    },
    [
      askInput,
      attachedImages,
      chatIsStreaming,
      chatMessages.length,
      clearAttachedImages,
      isLoading,
      screenshotIntent,
      send,
      setOutputMode,
    ],
  );

  const handleRefineChat = useCallback(
    (preset: RefinementPreset) => {
      if (isLoading || chatIsStreaming) return;
      setOutputMode("chat");
      setOutputCollapsed(false);
      void send({ text: preset.askPrompt });
    },
    [chatIsStreaming, isLoading, send, setOutputMode],
  );

  const handleRegenerateChat = useCallback(() => {
    if (isLoading || chatIsStreaming) return;
    setOutputMode("chat");
    setOutputCollapsed(false);
    void chatRegenerate();
  }, [chatIsStreaming, chatRegenerate, isLoading, setOutputMode]);

  // Mic dictation for the compact Ask AI drawer. Mirrors QuestionAssistant:
  // interim transcripts live-fill the input, stop auto-submits, cancel
  // (drag-off) just drops the recording.
  const askMic = useAskMic({
    onTranscript: (text) => {
      setAskInput(micPrefixRef.current + text);
    },
    onFinal: (finalText) => {
      const merged = (micPrefixRef.current + finalText).trim();
      void submitAskInput(merged);
    },
  });

  // Captured at arm-time so a user who's already typed something can hold
  // the mic and dictate an addition (the typed prefix is preserved).
  // Also opens the drawer + focuses the input so the live transcript
  // appears in front of the user as they speak.
  const onMicArm = useCallback(() => {
    if (!askMode) setAskMode(true);
    micPrefixRef.current = askInput ? `${askInput} ` : "";
    if (!isStealthRef.current) {
      setTimeout(() => {
        if (!isStealthRef.current) {
          askInputRef.current?.focus();
        }
      }, 50);
    }
  }, [askInput, askMode, isStealthRef]);

  // Push-to-talk: hold the mic button — or Ctrl+Space from anywhere
  // (Space only on non-interactive regions) — to record. Release
  // auto-submits. Disabled mid-completion so a stray hold can't race a
  // duplicate request. The global hotkey is always on for this surface
  // so the user can dictate without first opening the Ask drawer.
  const isAnyStreaming = isLoading || chatIsStreaming;

  const ptt = useMicPushToTalk(askMic, {
    onArm: onMicArm,
    enableHotkey: compactMode,
    disabled: isAnyStreaming,
  });

  const toggleAskComposer = useCallback(() => {
    if (askMode) {
      clearAttachedImages();
      setAskMode(false);
    } else {
      setAskMode(true);
      setTimeout(() => askInputRef.current?.focus(), 50);
    }
  }, [askMode, clearAttachedImages]);

  useAskKeyboard({
    enabled: compactMode,
    isMicActive: askMic.isActive,
    isChatStreaming: chatIsStreaming,
    onMicCancel: () => ptt.cancel(),
    onChatAbort: () => chatAbort(),
    onNewChat: () => {
      chatReset();
      setAskInput("");
      clearAttachedImages();
      setOutputMode("chat");
      setAskMode(true);
    },
    onEscapeFallback: () => {
      if (isLoading) {
        abortGeneration();
        return true;
      }
      if (showStyleTray && !isEditableTarget(document.activeElement)) {
        setShowStyleTray(false);
        return true;
      }
      if (askMode && !isEditableTarget(document.activeElement)) {
        setAskMode(false);
        return true;
      }
      return false;
    },
  });

  // Compact-only shortcuts: Mod+Enter (Copilot) and Alt+A (toggle Ask drawer).
  // Mod+Shift+N and Esc live in useAskKeyboard.
  useEffect(() => {
    if (!compactMode) return;
    const handler = (e: KeyboardEvent) => {
      const modKey = e.ctrlKey || e.metaKey;

      if (
        modKey &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key === "Enter" || e.key === "Return")
      ) {
        // Let the Ask drawer handle Enter / Mod+Enter for chat submit.
        if (isEditableTarget(e.target)) return;
        if (isLoading) {
          if (activeFlag === FLAGS.COPILOT) {
            e.preventDefault();
            abortGeneration();
          }
          return;
        }
        e.preventDefault();
        void handleGenerate(FLAGS.COPILOT);
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyA") {
        e.preventDefault();
        toggleAskComposer();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    abortGeneration,
    activeFlag,
    compactMode,
    handleGenerate,
    isLoading,
    toggleAskComposer,
  ]);

  // OS-level global shortcuts (Cmd/Ctrl+Shift+G/S/M/Enter/Backspace) that fire
  // even when a browser webpage has keyboard focus.
  useEffect(() => {
    if (!compactMode) return;
    const onGlobalAction = (event: Event) => {
      const action = (event as CustomEvent<GlobalShortcutAction>).detail;
      if (action === "generate-answer") {
        if (isLoading && activeFlag === FLAGS.COPILOT) {
          abortGeneration();
        } else if (!isLoading) {
          handleGenerate(FLAGS.COPILOT);
        }
        return;
      }
      if (action === "generate-summary") {
        if (isLoading && activeFlag === FLAGS.SUMMARIZER) {
          abortGeneration();
        } else if (!isLoading) {
          handleGenerate(FLAGS.SUMMARIZER);
        }
        return;
      }
      if (action === "solve-ask") {
        if (chatIsStreaming) {
          chatAbort();
        } else if (
          !isLoading &&
          (askInput.trim() || attachedImages.length > 0)
        ) {
          setAskMode(true);
          void submitAskInput();
        }
        return;
      }
      if (action === "clear-ask-screenshots") {
        setCaptureError(null);
        if (attachedImages.length > 0) {
          clearScreenshotClearNotice();
          clearAttachedImages();
        } else {
          showScreenshotClearNotice(NO_SCREENSHOTS_QUEUED_MESSAGE);
          announce(NO_SCREENSHOTS_QUEUED_MESSAGE, "polite");
        }
        return;
      }
      if (action === "toggle-ask-mic") {
        if (askMic.isActive) {
          askMic.stop();
        } else if (!isAnyStreaming) {
          onMicArm();
          void askMic.start();
        }
        return;
      }
      if (action === "toggle-read-aloud") {
        if (isReadAloudSpeaking) {
          stopReadAloud();
        } else if (outputMode === "chat") {
          const latestAssistant = [...chatMessages]
            .reverse()
            .find((m) => m.role === "assistant" && m.text.trim());
          if (latestAssistant) {
            speakReadAloud(latestAssistant.text);
          }
        } else {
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
    abortGeneration,
    activeFlag,
    announce,
    askInput,
    askMic,
    attachedImages.length,
    chatAbort,
    chatIsStreaming,
    chatMessages,
    clearAttachedImages,
    clearScreenshotClearNotice,
    compactMode,
    getCompletion,
    handleGenerate,
    isAnyStreaming,
    isLoading,
    isReadAloudSpeaking,
    onMicArm,
    outputMode,
    showScreenshotClearNotice,
    speakReadAloud,
    stopReadAloud,
    submitAskInput,
  ]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (outputMode === "chat") {
      if (chatIsStreaming || !hasSaveableAskAnswer(chatMessages)) {
        return false;
      }
      const formatted = formatAskThreadForNote(chatMessages);
      if (!formatted) return false;
      const ok = await addInSavedData({
        data: formatted,
        tag: "Ask AI",
      });
      if (ok !== false) {
        trackAnalyticsEvent("completion_saved", {
          mode: "ask_ai",
          completion_length: formatted.length,
          surface: "compact",
        });
        return true;
      }
      return false;
    }

    const currentCompletion = getCompletion();
    if (isLoading || !currentCompletion.trim()) return false;
    const modeFlag = activeFlag ?? sessionFlag;
    const tag = modeFlag === FLAGS.SUMMARIZER ? "Summarizer" : "Copilot";
    const ok = await addInSavedData({
      data: currentCompletion,
      tag,
    });
    if (ok !== false) {
      trackAnalyticsEvent("completion_saved", {
        mode: tag.toLowerCase(),
        completion_length: currentCompletion.length,
        surface: "compact",
      });
      return true;
    }
    return false;
  }, [
    activeFlag,
    addInSavedData,
    chatIsStreaming,
    chatMessages,
    getCompletion,
    isLoading,
    outputMode,
    sessionFlag,
  ]);

  const handleToggleAutoAnswer = useCallback(() => {
    setAutoAnswer(!autoAnswer);
  }, [autoAnswer, setAutoAnswer]);

  const handleCaptureScreenClick = useCallback(() => {
    void handleCaptureScreen();
  }, [handleCaptureScreen]);

  const handleToggleContext = useCallback(() => {
    setShowContext((s) => {
      const next = !s;
      if (next) setShowStyleTray(false);
      return next;
    });
  }, []);

  const handleToggleStyleTray = useCallback(() => {
    setShowStyleTray((s) => {
      const next = !s;
      if (next) setShowContext(false);
      return next;
    });
  }, []);

  const handleToggleOutputCollapsed = useCallback(() => {
    setOutputCollapsed((c) => !c);
  }, []);

  const handleExpandTranscript = useCallback(() => {
    setTranscriptCollapsed(false);
  }, []);

  const handleToggleTranscriptCollapsed = useCallback(() => {
    setTranscriptCollapsed((c) => !c);
  }, []);

  const handleStartSession = useCallback(() => {
    void startSession();
  }, [startSession]);

  const handleDismissError = useCallback(() => {
    setError(null);
    chatClearError();
  }, [chatClearError, setError]);

  const clearAll = useCallback(() => {
    abortGeneration();
    setError(null);
    setTranscriptCollapsed(false);
    setOutputMode("transcript");
    setSessionFlag(FLAGS.COPILOT);
    void archiveActiveSession({ reason: "new-session", scope: "full" });
  }, [
    abortGeneration,
    archiveActiveSession,
    setError,
    setOutputMode,
    setSessionFlag,
  ]);

  const handleClearTranscription = useCallback(() => {
    void archiveActiveSession({
      reason: "clear-transcript",
      scope: "transcript-only",
    });
  }, [archiveActiveSession]);

  // hasOutput drives both the visibility of the output panel and the
  // parent's "needs expanded window" signal. We treat ANY pending state
  // (single-shot loading or chat streaming) and ANY actual content
  // (completion text, chat messages, or surfaced error) as output.
  const hasOutput =
    hasCompletion ||
    chatMessages.length > 0 ||
    isLoading ||
    chatIsStreaming ||
    error !== null ||
    chatError !== null;
  const hasVisibleOutput = hasOutput && !outputCollapsed;

  const showLiveTranscript = hasTranscript;

  const handleRetryOutputError = useMemo(() => {
    if (outputMode === "chat") {
      return chatError && chatCanRegenerate
        ? () => {
            void chatRegenerate();
          }
        : undefined;
    }
    return generateError && generateCanRegenerate
      ? () => {
          void generateRegenerate();
        }
      : undefined;
  }, [
    outputMode,
    chatError,
    chatCanRegenerate,
    chatRegenerate,
    generateError,
    generateCanRegenerate,
    generateRegenerate,
  ]);

  const activeTopError = topError ?? sttError ?? null;
  const activeTopErrorSource: TopErrorSource =
    topError !== undefined ? topErrorSource : sttError ? "stt" : null;
  const alertExpanded =
    Boolean(activeTopError) && expandedAlertMessage === activeTopError;

  const handleDismissCompactAlert = useCallback(() => {
    setExpandedAlertMessage(null);
    if (onDismissTopError) {
      onDismissTopError();
    } else if (sttError) {
      dismissSttError();
    }
  }, [dismissSttError, onDismissTopError, sttError]);

  const showSettingsAction = Boolean(
    activeTopError && onOpenSettings && isSettingsRelatedError(activeTopError),
  );

  const retryCompactAlert = useMemo(() => {
    if (!activeTopError) return null;
    if (activeTopErrorSource === "stt") {
      return () => void startSession();
    }
    if (
      activeTopErrorSource === "saveNote" &&
      (outputMode === "chat"
        ? !chatIsStreaming && hasSaveableAskAnswer(chatMessages)
        : !isLoading && hasCompletion)
    ) {
      return () => void handleSave();
    }
    if (activeTopErrorSource === "capture" && isElectron) {
      return () => void handleCaptureScreen();
    }
    return null;
  }, [
    activeTopError,
    activeTopErrorSource,
    chatIsStreaming,
    chatMessages,
    handleCaptureScreen,
    handleSave,
    hasCompletion,
    isElectron,
    isLoading,
    outputMode,
    startSession,
  ]);

  const compactLayout: CompactLayoutState = {
    showContext,
    showStyleTray,
    askMode,
    hasVisibleOutput,
    hasTranscript: showLiveTranscript,
    transcriptCollapsed,
    hasAttachedImages: attachedImages.length > 0,
    hasAlert: Boolean(activeTopError),
    alertExpanded,
    hasPendingUndo: Boolean(pendingUndo),
  };
  const compactHeight = resolveCompactHeight(compactLayout);

  useLayoutEffect(() => {
    onCompactHeightChange?.(compactHeight);
  }, [compactHeight, onCompactHeightChange]);

  const isNoInputWarning =
    !captureError && !chatError && generateErrorKind === "no-input";
  const isStartListeningDisabled =
    sessionState !== "idle" && sessionState !== "paused";

  const handleCheckAudio = useCallback(() => {
    onExitCompact?.();
    setActiveTab("settings");
  }, [onExitCompact, setActiveTab]);

  const noInputErrorAction = useMemo(
    () =>
      isNoInputWarning ? (
        <>
          {sessionState !== "live" && (
            <button
              type="button"
              disabled={isStartListeningDisabled}
              onClick={() =>
                void (sessionState === "paused"
                  ? reconnectAudio()
                  : handleStartSession())
              }
              className="cursor-pointer rounded-md bg-accent px-2 py-0.5 text-[10px] font-medium text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sessionState === "paused"
                ? "Reconnect Audio"
                : sessionState === "reconnecting"
                  ? "Reconnecting…"
                  : sessionState === "connecting" ||
                      sessionState === "fetching-key"
                    ? "Starting…"
                    : "Start Listening"}
            </button>
          )}
          <button
            type="button"
            onClick={handleCheckAudio}
            className="cursor-pointer text-[10px] text-text-secondary underline underline-offset-2 transition-colors hover:text-text-primary"
          >
            Check Audio
          </button>
        </>
      ) : undefined,
    [
      handleCheckAudio,
      handleStartSession,
      isNoInputWarning,
      isStartListeningDisabled,
      reconnectAudio,
      sessionState,
    ],
  );

  const canSave =
    outputMode === "chat"
      ? !chatIsStreaming && hasSaveableAskAnswer(chatMessages)
      : !isLoading && hasCompletion;

  return (
    <div className="flex flex-col h-full min-h-0 bg-transparent">
      <PageHeading srOnly>Compact Copilot</PageHeading>
      <CompactToolbar
        askMic={askMic}
        ptt={ptt}
        isLoading={isLoading}
        isAskBusy={isAnyStreaming}
        activeFlag={activeFlag}
        hasTranscript={hasTranscript}
        attachedImages={attachedImages}
        maxImages={MAX_IMAGES}
        isElectron={isElectron}
        isCapturing={isCapturing}
        askMode={askMode}
        showContext={showContext}
        showStyleTray={showStyleTray}
        styleTrayId="compact-model-style-tray"
        activeModelLabel={activeModelLabel}
        activeAnswerLength={preferences.answerLength}
        hasContextAttached={contextAttached}
        activeProfileName={profileName}
        hasOutput={hasOutput}
        outputCollapsed={outputCollapsed}
        showTranscriptPreview={transcriptCollapsed || !showLiveTranscript}
        onExpandTranscript={
          showLiveTranscript && transcriptCollapsed
            ? handleExpandTranscript
            : undefined
        }
        outputMode={outputMode}
        canSave={canSave}
        autoAnswer={autoAnswer}
        autoAnswerStatus={autoAnswerStatus}
        onToggleAutoAnswer={handleToggleAutoAnswer}
        onGenerate={handleGenerate}
        onStop={stop}
        onCaptureScreen={handleCaptureScreenClick}
        onToggleAskMode={toggleAskComposer}
        onToggleContext={handleToggleContext}
        onToggleStyleTray={handleToggleStyleTray}
        onToggleOutputCollapsed={handleToggleOutputCollapsed}
        onSave={handleSave}
        onClearTranscription={handleClearTranscription}
        onClearAll={clearAll}
        onExitCompact={onExitCompact}
      />

      {showStyleTray && (
        <ModelStyleTray
          id="compact-model-style-tray"
          variant="compact"
          savedProviders={savedProviders}
          activeProviderId={activeProviderId}
          switchingProviderId={switchingProviderId}
          providerError={providerError}
          preferences={preferences}
          onSelectProvider={(id) => void selectProvider(id)}
          onUpdatePreferences={updatePreferences}
          onOpenSettings={onOpenSettings}
        />
      )}

      {activeTopError && (
        <AlertBanner
          compact
          clickable
          message={activeTopError}
          onDismiss={handleDismissCompactAlert}
          onExpandedChange={(next) =>
            setExpandedAlertMessage(next ? activeTopError : null)
          }
          className="mx-2 mt-1.5 shrink-0 rounded-lg bg-surface-raised/95 backdrop-blur-md"
          action={
            retryCompactAlert || showSettingsAction ? (
              <>
                {showSettingsAction && onOpenSettings && (
                  <button
                    type="button"
                    data-clickable
                    className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/15 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={onOpenSettings}
                  >
                    Settings
                  </button>
                )}
                {retryCompactAlert && (
                  <button
                    type="button"
                    data-clickable
                    className="rounded-md border border-destructive/30 bg-destructive/15 px-2 py-0.5 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/25 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={retryCompactAlert}
                  >
                    Retry
                  </button>
                )}
              </>
            ) : undefined
          }
        />
      )}

      {showLiveTranscript && (
        <CompactLiveTranscript
          mode={hasVisibleOutput ? "ticker" : "list"}
          collapsed={transcriptCollapsed}
          onToggleCollapsed={handleToggleTranscriptCollapsed}
          focusedQuestion={focusedQuestion}
          onAnswerLine={handleAnswerLine}
          isAnswerBusy={isLoading}
        />
      )}

      {showContext && <CompactContextDrawer />}

      {askMode && (
        <CompactAskComposer
          askInput={askInput}
          setAskInput={setAskInput}
          askInputRef={askInputRef}
          attachedImages={attachedImages}
          removeImageAt={removeImageAt}
          clearAttachedImages={clearAttachedImages}
          maxImages={MAX_IMAGES}
          screenshotIntent={screenshotIntent}
          onSelectScreenshotIntent={setScreenshotIntent}
          chat={chat}
          askMic={askMic}
          ptt={ptt}
          isLoading={isLoading}
          isElectron={isElectron}
          isStealth={isStealth}
          setOutputMode={setOutputMode}
          submitAskInput={submitAskInput}
        />
      )}

      {hasVisibleOutput && (
        <OutputPanel
          outputMode={outputMode}
          chatMessages={chatMessages}
          chatError={chatError}
          chatIsStreaming={chatIsStreaming}
          error={error}
          errorVariant={isNoInputWarning ? "warning" : "error"}
          errorAction={noInputErrorAction}
          activeFlag={activeFlag}
          isLoading={isLoading}
          isRegenerating={isRegenerating}
          isIncompleteTurn={
            !isLoading &&
            activeTurnIndex >= 0 &&
            Boolean(turns[activeTurnIndex]?.incomplete)
          }
          focusedQuestion={focusedQuestion}
          isSummary={
            (isLoading && activeFlag === FLAGS.SUMMARIZER) ||
            (activeTurnIndex >= 0 &&
              turns[activeTurnIndex]?.kind === "summarizer")
          }
          turnsCount={turns.length}
          activeTurnIndex={activeTurnIndex}
          canGoPrevTurn={canGoPrevTurn}
          canGoNextTurn={canGoNextTurn}
          onPrevTurn={goPrevTurn}
          onNextTurn={goNextTurn}
          chatUserLabel={
            session?.user ? sessionDisplayName(session.user) : undefined
          }
          onDismissError={handleDismissError}
          onRetry={handleRetryOutputError}
          onRefine={(preset) => {
            setAskMode(false);
            setOutputCollapsed(false);
            void generateRefine(preset);
          }}
          onRegenerate={() => {
            setAskMode(false);
            setOutputCollapsed(false);
            void generateRegenerate();
          }}
          canRegenerate={generateCanRegenerate}
          onChatRefine={handleRefineChat}
          onChatRegenerate={handleRegenerateChat}
          chatCanRegenerate={chatCanRegenerate}
          onOpenSettings={onOpenSettings}
        />
      )}

      <ScreenshotClearNotice message={screenshotClearNotice} />
    </div>
  );
}
