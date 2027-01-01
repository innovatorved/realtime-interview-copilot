"use client";

import {
  ArrowUp,
  BookmarkPlus,
  Camera,
  Check,
  ChevronDown,
  Copy,
  FileDown,
  Image as ImageIcon,
  Mic,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useAppBackdrop } from "@/components/AppBackdropContext";
import { AskListeningBanner } from "@/components/ask/AskListeningBanner";
import {
  NO_SCREENSHOTS_QUEUED_MESSAGE,
  ScreenshotClearNotice,
  useScreenshotClearNotice,
} from "@/components/ask/ScreenshotClearNotice";
import { ScreenshotIntentChips } from "@/components/ask/ScreenshotIntentChips";
import { useAskAttachments } from "@/components/ask/useAskAttachments";
import { useAskKeyboard } from "@/components/ask/useAskKeyboard";
import { InterviewContextEditor } from "@/components/InterviewContextEditor";
import { PageHeading } from "@/components/shell/PageHeading";
import { ActionButton, Button } from "@/components/ui/button";
import { ChatThread } from "@/components/ui/ChatThread";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { formatShortcut, Kbd } from "@/components/ui/Kbd";
import { LevelMeter } from "@/components/ui/LevelMeter";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { useSharedAskChat } from "@/components/AskChatProvider";
import { useInterviewContextSelector } from "@/components/InterviewContextProvider";
import { useTab } from "@/components/TabContext";
import type { GlobalShortcutAction } from "@/electron";
import { useAskMic } from "@/hooks/useAskMic";
import { GLOBAL_SHORTCUT_DOM_EVENT } from "@/hooks/useGlobalShortcuts";
import { useMicPushToTalk } from "@/hooks/useMicPushToTalk";
import { useStealthLock } from "@/hooks/useStealthLock";
import {
  formatAskThreadForNote,
  formatAskThreadMarkdown,
  hasSaveableAskAnswer,
} from "@/lib/ask-thread-format";
import { sessionDisplayName } from "@/lib/session-display";
import { authClient } from "@/lib/auth-client";
import { copyToClipboard, downloadTextFile } from "@/lib/browser-utils";
import { MAX_IMAGES } from "@/lib/constant";
import type { HistoryData } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  overlayErrorBlock,
  overlayInput,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import type { RefinementPreset } from "@/lib/refinement-presets";
import {
  DEFAULT_SCREENSHOT_INTENT_ID,
  getScreenshotIntentPreset,
  type ScreenshotIntentId,
} from "@/lib/vision-screenshot";

interface QuestionAssistantProps {
  addInSavedData?: (data: HistoryData) => Promise<boolean> | boolean | void;
  isActive?: boolean;
}

export function QuestionAssistant({
  addInSavedData,
  isActive = false,
}: QuestionAssistantProps) {
  const { data: session } = authClient.useSession();
  const { isElectron } = useAppBackdrop();
  const { isStealthRef } = useStealthLock();
  const announce = useLiveAnnouncement();
  const {
    notice: screenshotClearNotice,
    showNotice: showScreenshotClearNotice,
    clearNotice: clearScreenshotClearNotice,
  } = useScreenshotClearNotice();
  const { compactMode } = useTab();
  const [question, setQuestion] = useState("");
  const [screenshotIntent, setScreenshotIntent] = useState<ScreenshotIntentId>(
    DEFAULT_SCREENSHOT_INTENT_ID,
  );
  const [contextOpen, setContextOpen] = useState(false);
  const contextDrawerId = useId();
  const [copiedThread, setCopiedThread] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const stickToTopRef = useRef(true);

  const chat = useSharedAskChat();
  const { messages, isLoading, send, abort, reset, regenerate, canRegenerate } =
    chat;
  const hasResume = useInterviewContextSelector((s) =>
    Boolean(s.resumeText?.trim()),
  );
  const hasJd = useInterviewContextSelector((s) =>
    Boolean(s.jobDescription.trim()),
  );
  const hasNotes = useInterviewContextSelector((s) =>
    Boolean(s.interviewNotes.trim()),
  );
  const hasSupportingDocs = useInterviewContextSelector((s) =>
    s.supportingDocs.some((doc) => doc.enabled && doc.content.trim()),
  );
  const hasAnyContext = hasResume || hasJd || hasNotes || hasSupportingDocs;
  const toggleContextDrawer = useCallback(() => {
    setContextOpen((open) => !open);
  }, []);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const error = chat.error ?? captureError;

  const micPrefixRef = useRef<string>("");

  const {
    attachedImages,
    isCapturing,
    removeImageAt,
    clearAttachedImages,
    captureScreen: handleCaptureScreen,
  } = useAskAttachments({
    bridgeEnabled: !compactMode,
    inputRef,
    surface: "full",
    onError: setCaptureError,
  });

  // Track the length of the last message's text so the effect re-runs as
  // tokens stream in (chat.messages identity doesn't change between
  // setMessages calls in the same array shape — but the array length and
  // tail text length DO change, which is what we want).
  const lastMessageText =
    messages.length > 0 ? messages[messages.length - 1].text : "";

  // Auto-scroll to the newest turn while a new turn appears / streams, unless the
  // user has scrolled up to re-read an earlier answer. The deps are
  // there to TRIGGER this effect on every token / new turn — the effect
  // body itself reads them only through scrollRef, which biome's
  // useExhaustiveDependencies can't see.
  // biome-ignore lint/correctness/useExhaustiveDependencies: deps drive re-run, not body reads
  useEffect(() => {
    if (!scrollRef.current) return;
    if (!stickToTopRef.current) return;
    scrollRef.current.scrollTop = 0;
  }, [messages.length, lastMessageText, isLoading]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromTop = el.scrollTop;
    const atTop = distanceFromTop < 24;
    stickToTopRef.current = atTop;
    setShowScrollTop(!atTop && el.scrollHeight > el.clientHeight + 80);
  }, []);

  const scrollToLatest = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: 0, behavior: "smooth" });
    stickToTopRef.current = true;
    setShowScrollTop(false);
  }, []);

  const submitQuestion = useCallback(
    async (textOverride?: string) => {
      if (isLoading) return;
      const raw = textOverride ?? question;
      if (!raw.trim() && attachedImages.length === 0) return;

      stickToTopRef.current = true;
      setShowScrollTop(false);

      const turnNumber = messages.length / 2 + 1;
      trackAnalyticsEvent("question_asked", {
        question_length: raw.length,
        has_image: attachedImages.length > 0,
        image_count: attachedImages.length,
        chat_turn: Math.floor(turnNumber),
        is_follow_up: messages.length > 0,
      });

      const effectivePrompt =
        raw.trim() || getScreenshotIntentPreset(screenshotIntent).prompt;
      const imagesSnapshot =
        attachedImages.length > 0 ? [...attachedImages] : undefined;

      setQuestion("");
      clearAttachedImages();
      micPrefixRef.current = "";

      await send({ text: effectivePrompt, images: imagesSnapshot });
    },
    [
      attachedImages,
      clearAttachedImages,
      isLoading,
      messages.length,
      question,
      screenshotIntent,
      send,
    ],
  );

  const handleRefine = useCallback(
    (preset: RefinementPreset) => {
      if (isLoading) return;
      stickToTopRef.current = true;
      setShowScrollTop(false);
      void send({ text: preset.askPrompt });
    },
    [isLoading, send],
  );

  const handleRegenerate = useCallback(() => {
    if (isLoading) return;
    stickToTopRef.current = true;
    setShowScrollTop(false);
    void regenerate();
  }, [isLoading, regenerate]);

  // Mic-driven dictation. Interim transcripts live-update the question
  // input; on `stop()` (commit) we finalize and auto-submit. `cancel()`
  // (drag-off / window blur) clears the WS without submitting.
  const askMic = useAskMic({
    onTranscript: (text) => {
      setQuestion(micPrefixRef.current + text);
    },
    onFinal: (finalText) => {
      const merged = (micPrefixRef.current + finalText).trim();
      void submitQuestion(merged);
    },
  });

  // Captured at arm-time so a user who's already typed something can hold
  // the mic, dictate more, and the captured prefix is preserved.
  const onMicArm = useCallback(() => {
    micPrefixRef.current = question ? `${question} ` : "";
  }, [question]);

  // Push-to-talk: hold the mic button — or Ctrl+Space from anywhere
  // (Space only on non-interactive regions) — to record. Release
  // auto-submits. Disabled while a completion is in flight so a stray
  // hold can't kick off a duplicate request mid-stream.
  const ptt = useMicPushToTalk(askMic, {
    onArm: onMicArm,
    enableHotkey: isActive,
    disabled: isLoading,
  });

  useEffect(() => {
    if (compactMode) return;
    const onGlobalAction = (event: Event) => {
      const action = (event as CustomEvent<GlobalShortcutAction>).detail;
      if (action === "solve-ask") {
        if (isLoading) {
          abort();
        } else if (question.trim() || attachedImages.length > 0) {
          void submitQuestion();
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
      if (action !== "toggle-ask-mic") return;
      if (askMic.isActive) {
        askMic.stop();
      } else if (!isLoading) {
        onMicArm();
        void askMic.start();
      }
    };
    window.addEventListener(GLOBAL_SHORTCUT_DOM_EVENT, onGlobalAction);
    return () =>
      window.removeEventListener(GLOBAL_SHORTCUT_DOM_EVENT, onGlobalAction);
  }, [
    abort,
    announce,
    askMic,
    attachedImages.length,
    clearAttachedImages,
    clearScreenshotClearNotice,
    compactMode,
    isLoading,
    onMicArm,
    question,
    showScreenshotClearNotice,
    submitQuestion,
  ]);

  // Declared up here (above the keydown effect) so the effect's dep
  // array can reference these without hitting a temporal-dead-zone
  // error during render.
  const handleStop = useCallback(
    (e?: React.MouseEvent<HTMLButtonElement>) => {
      // Belt + braces: prevent the click from bubbling up and triggering
      // a form submit (which would restart the request), and blur the
      // button so a subsequent Enter key press doesn't re-activate it.
      if (e) {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.blur();
      }
      abort();
    },
    [abort],
  );

  // Start a brand new conversation — clears the thread, any in-flight
  // stream, the composer text, and attached screenshots. Wired both to
  // the toolbar button and to Mod+Shift+N for keyboard discoverability.
  const handleNewChat = useCallback(() => {
    reset();
    setQuestion("");
    clearAttachedImages();
    setShowScrollTop(false);
    stickToTopRef.current = true;
    inputRef.current?.focus();
    trackAnalyticsEvent("ask_new_chat");
  }, [clearAttachedImages, reset]);

  const canSaveNote =
    Boolean(addInSavedData) && !isLoading && hasSaveableAskAnswer(messages);

  const handleSaveNote = useCallback(async () => {
    if (!addInSavedData || isLoading || !hasSaveableAskAnswer(messages)) {
      return;
    }
    const md = formatAskThreadForNote(messages);
    if (!md) return;
    const ok = await addInSavedData({ data: md, tag: "Ask AI" });
    if (ok !== false) {
      trackAnalyticsEvent("completion_saved", {
        mode: "ask_ai",
        completion_length: md.length,
        surface: "full",
      });
      setSavedNote(true);
      announce("Note saved");
      setTimeout(() => setSavedNote(false), 1800);
    }
  }, [addInSavedData, announce, isLoading, messages]);

  const handleCopyThread = useCallback(async () => {
    const md = formatAskThreadMarkdown(messages);
    if (!md) return;
    if (await copyToClipboard(md)) {
      trackAnalyticsEvent("ask_thread_copied", {
        turn_count: Math.floor(messages.length / 2),
      });
      setCopiedThread(true);
      announce("Conversation copied to clipboard");
      setTimeout(() => setCopiedThread(false), 1800);
    }
  }, [announce, messages]);

  const handleExportThread = useCallback(() => {
    const md = formatAskThreadMarkdown(messages);
    if (!md) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    downloadTextFile(md, `ask-ai-thread-${stamp}.md`);
    trackAnalyticsEvent("ask_thread_exported", {
      format: "markdown",
      turn_count: Math.floor(messages.length / 2),
    });
  }, [messages]);

  useAskKeyboard({
    enabled: isActive,
    isMicActive: askMic.isActive,
    isChatStreaming: isLoading,
    onMicCancel: () => ptt.cancel(),
    onChatAbort: () => abort(),
    onNewChat: handleNewChat,
    onEscapeFallback: () => {
      if (question) {
        setQuestion("");
        return true;
      }
      return false;
    },
  });

  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const modKey = e.metaKey || e.ctrlKey;
      if (modKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isActive]);

  useEffect(() => {
    if (isActive && !isStealthRef.current) {
      const timer = window.setTimeout(() => {
        if (!isStealthRef.current) {
          inputRef.current?.focus();
        }
      }, 10);
      return () => window.clearTimeout(timer);
    }
  }, [isActive, isStealthRef]);

  const handleSubmit = useCallback(
    (e: React.SubmitEvent<HTMLFormElement>) => {
      e.preventDefault();
      e.stopPropagation();
      void submitQuestion();
    },
    [submitQuestion],
  );

  const hasContent = messages.length > 0 || isLoading || !!error;

  return (
    <div className="w-full h-full flex flex-col overflow-hidden">
      <PageHeading srOnly>Ask AI</PageHeading>
      <div className="shrink-0 app-toolbar">
        <div className="w-full max-w-3xl mx-auto px-3 pt-2 pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={toggleContextDrawer}
                aria-expanded={contextOpen}
                aria-controls={contextDrawerId}
                title={
                  contextOpen
                    ? "Hide interview context"
                    : hasAnyContext
                      ? "Edit interview notes, resume, or job description"
                      : "Add interview notes, resume, or job description"
                }
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  contextOpen
                    ? "border-accent/30 bg-accent-muted text-accent-text"
                    : "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
                )}
              >
                <SlidersHorizontal
                  className={cn(
                    "h-3 w-3 shrink-0",
                    contextOpen || hasAnyContext
                      ? "text-accent-text"
                      : "text-text-tertiary",
                  )}
                  aria-hidden
                />
                <span>Context</span>
                <ChevronDown
                  className={cn(
                    "h-3 w-3 shrink-0 transition-transform duration-150",
                    contextOpen && "rotate-180",
                  )}
                  aria-hidden
                />
              </button>
              {hasResume && (
                <button
                  type="button"
                  onClick={toggleContextDrawer}
                  aria-expanded={contextOpen}
                  aria-controls={contextDrawerId}
                  title="Edit attached resume"
                  className="eco-pill eco-pill--blue cursor-pointer transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Resume
                </button>
              )}
              {hasJd && (
                <button
                  type="button"
                  onClick={toggleContextDrawer}
                  aria-expanded={contextOpen}
                  aria-controls={contextDrawerId}
                  title="Edit job description"
                  className="eco-pill cursor-pointer transition-colors hover:border-border-strong hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  JD
                </button>
              )}
              {hasNotes && (
                <button
                  type="button"
                  onClick={toggleContextDrawer}
                  aria-expanded={contextOpen}
                  aria-controls={contextDrawerId}
                  title="Edit interview notes"
                  className="eco-pill eco-pill--green cursor-pointer transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Notes
                </button>
              )}
              {messages.length > 0 && (
                <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
                  · {Math.ceil(messages.length / 2)} turn
                  {messages.length > 2 ? "s" : ""}
                </span>
              )}
            </div>
            {messages.length > 0 && (
              <div className="flex shrink-0 items-center gap-1.5">
                {addInSavedData && (
                  <ActionButton
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleSaveNote()}
                    disabled={!canSaveNote}
                    label={savedNote ? "Saved" : "Save note"}
                    labelContext={savedNote ? "to notes" : "from Ask AI thread"}
                    labelVisibility="sm"
                    title={
                      savedNote
                        ? "Saved to notes"
                        : "Save Ask AI thread to notes"
                    }
                    icon={
                      savedNote ? (
                        <Check
                          className="w-2.5 h-2.5 text-accent-text"
                          aria-hidden="true"
                        />
                      ) : (
                        <BookmarkPlus
                          className="w-2.5 h-2.5"
                          aria-hidden="true"
                        />
                      )
                    }
                    className="h-auto shrink-0 gap-1 rounded-md border border-border-subtle px-2 py-1 text-[10px] font-normal text-text-tertiary transition-colors hover:border-accent/30 hover:bg-accent-muted hover:text-accent-text disabled:opacity-45 cursor-pointer"
                  />
                )}
                <ActionButton
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleCopyThread()}
                  label={copiedThread ? "Copied" : "Copy"}
                  labelContext="thread as Markdown"
                  labelVisibility="sm"
                  title={
                    copiedThread
                      ? "Copied thread as Markdown"
                      : "Copy thread as Markdown"
                  }
                  icon={
                    copiedThread ? (
                      <Check
                        className="w-2.5 h-2.5 text-accent-text"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy className="w-2.5 h-2.5" aria-hidden="true" />
                    )
                  }
                  className="h-auto shrink-0 gap-1 rounded-md border border-border-subtle px-2 py-1 text-[10px] font-normal text-text-tertiary transition-colors hover:border-accent/30 hover:bg-accent-muted hover:text-accent-text cursor-pointer"
                />
                <ActionButton
                  variant="ghost"
                  size="sm"
                  onClick={handleExportThread}
                  label="Export .md"
                  labelContext="thread as Markdown"
                  labelVisibility="sm"
                  title="Export thread as Markdown (.md)"
                  icon={
                    <FileDown
                      className="h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  }
                  className="h-7 shrink-0 gap-1 px-2 text-[11px] text-text-secondary hover:text-text-primary"
                />
                <ActionButton
                  variant="ghost"
                  size="sm"
                  onClick={handleNewChat}
                  label="New chat"
                  description="Start a new Ask AI conversation"
                  shortcut={["Mod", "Shift", "N"]}
                  shortcutPlacement="inside"
                  shortcutSize="xs"
                  shortcutClassName="hidden md:inline-flex ml-0.5 text-text-tertiary"
                  title={`Start a new chat (${formatShortcut(["Mod", "Shift", "N"])})`}
                  icon={<Plus className="w-2.5 h-2.5" aria-hidden="true" />}
                  className="h-auto shrink-0 gap-1 rounded-md border border-border-subtle px-2 py-1 text-[10px] font-normal text-text-tertiary transition-colors hover:border-accent/30 hover:bg-accent-muted hover:text-accent-text cursor-pointer"
                />
              </div>
            )}
          </div>

          {contextOpen && (
            <section
              id={contextDrawerId}
              aria-label="Interview context"
              className="mb-2.5 rounded-lg border border-border-default bg-surface-raised/85 p-3 animate-fade-in-scale"
            >
              <InterviewContextEditor variant="drawer" />
            </section>
          )}

          {/* Attached screenshots: horizontal row of thumbnails with a per-thumb
              remove button. Cap is MAX_IMAGES; the small counter on the right
              hints at the remaining slots so the cap isn't surprising. */}
          {attachedImages.length > 0 && (
            <div className="mb-1.5 flex items-center gap-2 rounded-lg border border-accent/20 bg-accent-muted/40 p-1.5 animate-fade-in-scale">
              <div className="custom-scrollbar flex min-w-0 flex-1 items-center gap-2.5 overflow-x-auto pt-2 pr-1">
                <div className="flex shrink-0 items-center gap-2.5">
                  {attachedImages.map((src, idx) => (
                    <div
                      key={`${src.length}-${src.slice(-32)}`}
                      className="relative shrink-0 group"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={src}
                        alt={`Attached screenshot ${idx + 1}`}
                        className="w-12 h-8 object-cover rounded-md border border-border-default"
                      />
                      <button
                        type="button"
                        onClick={() => removeImageAt(idx)}
                        aria-label={`Remove screenshot ${idx + 1}`}
                        className="absolute -top-2 -right-2 inline-flex h-6 w-6 items-center justify-center rounded-full border border-border-default bg-surface-raised text-text-secondary opacity-85 transition-opacity hover:bg-surface-elevated hover:text-text-primary hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
                <div
                  className="h-5 w-px shrink-0 bg-border-default"
                  aria-hidden="true"
                />
                <ScreenshotIntentChips
                  selectedIntent={screenshotIntent}
                  onSelectIntent={setScreenshotIntent}
                  disabled={isLoading}
                  density="compact"
                />
              </div>
              <div className="flex shrink-0 items-center gap-1.5 pr-0.5">
                <p className="flex items-center gap-1 text-[10px] font-medium tabular-nums text-accent-text">
                  <ImageIcon className="w-3 h-3" />
                  {attachedImages.length}/{MAX_IMAGES}
                </p>
                {isElectron && (
                  <>
                    <button
                      type="button"
                      disabled={isLoading}
                      onClick={() => void submitQuestion()}
                      title={`Solve queued screenshots (${formatShortcut(["Mod", "Shift", "Enter"])})`}
                      className="inline-flex items-center gap-1 rounded border border-accent/30 bg-accent-muted/80 px-1.5 py-0.5 text-[10px] font-medium text-accent-text transition-colors hover:bg-accent-muted disabled:opacity-50 cursor-pointer"
                    >
                      <span>Solve</span>
                      <Kbd
                        keys={["Mod", "Shift", "Enter"]}
                        size="xs"
                        className="text-accent-text"
                      />
                    </button>
                    <button
                      type="button"
                      disabled={isLoading}
                      onClick={clearAttachedImages}
                      title={`Clear queued screenshots (${formatShortcut(["Mod", "Shift", "Backspace"])})`}
                      className="inline-flex items-center gap-1 rounded border border-border-default bg-surface-elevated/80 px-1.5 py-0.5 text-[10px] font-medium text-text-secondary transition-colors hover:text-text-primary disabled:opacity-50 cursor-pointer"
                    >
                      <span>Clear</span>
                      <Kbd
                        keys={["Mod", "Shift", "Backspace"]}
                        size="xs"
                        className="text-text-secondary"
                      />
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Live "listening" banner while a hold is active — gives the
              user an unambiguous "yes, the mic is on right now" signal,
              with a live audio-level meter so they can see their voice
              register even if they haven't said enough to transcribe yet.
              Critical UX: without this, a silently denied mic permission
              looks identical to "I just haven't talked yet". */}
          <AskListeningBanner askMic={askMic} ptt={ptt} density="default" />

          <FormField
            id="ask-ai-input"
            label="Ask AI question"
            hideLabel
            error={askMic.error}
            errorClassName="mt-2 text-[11px]"
            className="space-y-0"
          >
            {(fieldProps) => (
              <form
                onSubmit={handleSubmit}
                className="flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-elevated/60 p-1.5"
              >
                <Input
                  ref={inputRef}
                  {...fieldProps}
                  name="question"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder={
                    askMic.state === "recording"
                      ? "Listening… speak your question"
                      : attachedImages.length > 0
                        ? "Add a question (optional) or press Enter…"
                        : "Ask the AI anything…"
                  }
                  disabled={isLoading}
                  className="h-9 min-w-0 flex-1 border-0 bg-transparent px-2.5 text-xs shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
                />
                <div className="flex shrink-0 items-center gap-1">
                  <ActionButton
                    variant="ghost"
                    size="icon"
                    {...ptt.pointerHandlers}
                    {...ptt.keyboardHandlers}
                    disabled={isLoading}
                    label={
                      askMic.state === "recording"
                        ? ptt.isTapLocked
                          ? "Stop recording and send"
                          : "Recording voice question"
                        : "Voice input"
                    }
                    labelVisibility="sr-only"
                    description={
                      askMic.state === "recording"
                        ? ptt.isTapLocked
                          ? "Tap to stop and send"
                          : "Release to send"
                        : "Tap to start recording, hold to push-to-talk"
                    }
                    shortcut={["Ctrl", "Space"]}
                    shortcutSize="xs"
                    shortcutClassName="hidden text-text-secondary sm:inline-flex"
                    aria-pressed={askMic.state === "recording"}
                    title={
                      askMic.state === "recording"
                        ? ptt.isTapLocked
                          ? `Tap to stop & send (or ${formatShortcut(["Ctrl", "Space"])})`
                          : "Release to send"
                        : `Tap to start · Hold to push-to-talk (${formatShortcut(["Ctrl", "Space"])})`
                    }
                    icon={<Mic className="h-3.5 w-3.5" aria-hidden="true" />}
                    trailing={
                      askMic.state === "recording" ? (
                        <LevelMeter
                          level={askMic.level}
                          activeClassName="bg-destructive"
                          inactiveClassName="bg-destructive/25"
                          className="h-3"
                        />
                      ) : undefined
                    }
                    className={cn(
                      "relative h-auto w-auto shrink-0 gap-1 rounded-md p-1.5 transition-all select-none touch-none cursor-pointer",
                      askMic.state === "recording"
                        ? ptt.isTapLocked
                          ? "bg-destructive-muted text-destructive ring-2 ring-destructive/50 hover:bg-destructive-muted hover:text-destructive"
                          : "bg-destructive-muted text-destructive ring-2 ring-destructive/30 hover:bg-destructive-muted hover:text-destructive"
                        : askMic.state === "fetching-key" ||
                            askMic.state === "connecting"
                          ? "animate-pulse bg-accent-muted text-accent-text hover:bg-accent-muted hover:text-accent-text motion-reduce:animate-none motion-reduce:ring-1 motion-reduce:ring-accent/40"
                          : "text-text-tertiary hover:bg-surface-overlay hover:text-text-primary",
                    )}
                  />
                  {isElectron && (
                    <ActionButton
                      variant="ghost"
                      size="icon"
                      onClick={handleCaptureScreen}
                      disabled={
                        isLoading ||
                        isCapturing ||
                        attachedImages.length >= MAX_IMAGES
                      }
                      label="Attach screenshot"
                      labelVisibility="sr-only"
                      description={
                        attachedImages.length >= MAX_IMAGES
                          ? `Maximum ${MAX_IMAGES} screenshots attached`
                          : "Capture and attach a screen image to your question"
                      }
                      shortcut={["Mod", "Shift", "1"]}
                      shortcutSize="xs"
                      shortcutClassName="hidden text-accent-text/90 xl:inline-flex"
                      title={
                        attachedImages.length >= MAX_IMAGES
                          ? `Maximum ${MAX_IMAGES} screenshots attached`
                          : `Attach screenshot (${formatShortcut(["Mod", "Shift", "1"])})`
                      }
                      icon={
                        <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                      }
                      className={cn(
                        "h-auto w-auto shrink-0 gap-1 rounded-md p-1.5 transition-colors cursor-pointer",
                        isCapturing
                          ? "animate-pulse text-accent-text motion-reduce:animate-none motion-reduce:bg-accent-muted motion-reduce:ring-1 motion-reduce:ring-accent/40"
                          : attachedImages.length > 0
                            ? "bg-accent-muted text-accent-text hover:bg-accent-muted hover:text-accent-text"
                            : "text-text-tertiary hover:bg-surface-overlay hover:text-text-primary",
                      )}
                    />
                  )}
                </div>
                <Button
                  type={isLoading ? "button" : "submit"}
                  disabled={
                    !isLoading &&
                    !question.trim() &&
                    attachedImages.length === 0
                  }
                  onClick={isLoading ? handleStop : undefined}
                  title={isLoading ? "Stop (Esc)" : "Ask (Enter)"}
                  className={cn(
                    "h-9 shrink-0 px-3 text-xs",
                    isLoading && "bg-destructive hover:bg-destructive/90",
                  )}
                  variant={isLoading ? "destructive" : "default"}
                >
                  {isLoading ? (
                    <span className="flex items-center gap-1">
                      <Square className="w-3 h-3" />
                      Stop
                      <Kbd
                        keys="Esc"
                        size="xs"
                        className="text-white/80 ml-0.5"
                      />
                    </span>
                  ) : (
                    <span className="flex items-center gap-1">
                      <Sparkles className="w-3 h-3" />
                      Ask
                    </span>
                  )}
                </Button>
              </form>
            )}
          </FormField>
        </div>
      </div>

      <div className="flex-1 min-h-0 relative">
        <div
          ref={scrollRef}
          data-copilot-scroll
          onScroll={handleScroll}
          aria-busy={isLoading ? "true" : undefined}
          className="h-full overflow-y-auto custom-scrollbar scroll-pb-[var(--scroll-offset-overlay-bottom)]"
        >
          <div className="w-full max-w-3xl mx-auto px-3 py-3 pb-16">
            {error && (
              <div
                role="alert"
                className={`mb-2 p-2 text-xs text-destructive animate-fade-in-scale ${overlayErrorBlock}`}
              >
                <span>{error}</span>
                {canRegenerate && !isLoading && (
                  <button
                    type="button"
                    onClick={() => void regenerate()}
                    className="ml-2 underline underline-offset-2 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}

            {/* Conversation thread. Each user/assistant pair is rendered
                as a bubble; the pending assistant bubble at the tail
                shows a typing indicator until tokens arrive, then a
                blinking caret while text streams. */}
            {messages.length > 0 && (
              <ChatThread
                messages={messages}
                density="compact"
                userLabel={
                  session?.user ? sessionDisplayName(session.user) : undefined
                }
                onRefine={handleRefine}
                onRegenerate={handleRegenerate}
                canRegenerate={canRegenerate}
                isBusy={isLoading}
              />
            )}

            {!hasContent && (
              <div className="flex flex-col items-center text-center pt-6 pb-4 space-y-4">
                <div className="grid grid-cols-2 gap-2.5 max-w-lg w-full">
                  {[
                    "Tell me about yourself",
                    "Why this company?",
                    "Describe a challenge you overcame",
                    "What are your strengths?",
                  ].map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => setQuestion(suggestion)}
                      className={`rounded-md border border-border-default px-3 py-2.5 text-left text-xs text-text-secondary transition-colors hover:border-border-strong hover:bg-surface-overlay hover:text-text-primary cursor-pointer ${overlayInput} ${overlayTextShadow}`}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-text-tertiary">
                  <span className="inline-flex items-center gap-1">
                    <Kbd keys={["Ctrl", "Space"]} size="xs" />
                    <span>talk</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Kbd keys={["Mod", "K"]} size="xs" />
                    <span>focus</span>
                  </span>
                  {isElectron && (
                    <span className="inline-flex items-center gap-1">
                      <Kbd keys={["Mod", "Shift", "1"]} size="xs" />
                      <span>screenshot</span>
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1">
                    <Kbd keys="Esc" size="xs" />
                    <span>stop</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Kbd keys={["Mod", "Shift", "N"]} size="xs" />
                    <span>new chat</span>
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {showScrollTop && (
          <button
            type="button"
            onClick={scrollToLatest}
            aria-label="Scroll to latest"
            className="animate-fade-in-scale absolute bottom-4 right-4 z-10 flex items-center gap-1.5 rounded-full border border-accent/35 bg-surface-elevated px-3 py-1.5 text-[11px] text-accent-text shadow-lg transition-colors hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
          >
            <ArrowUp className="h-3 w-3" />
            Latest
          </button>
        )}
      </div>

      <ScreenshotClearNotice message={screenshotClearNotice} />
    </div>
  );
}
