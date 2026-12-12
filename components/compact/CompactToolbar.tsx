"use client";

/** The compact toolbar — the visible strip when no answer has been
 *  requested. Pure presentational: every callback and piece of state
 *  is supplied by the parent CompactCopilot. */

import {
  BookmarkPlus,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Eraser,
  FileText,
  Maximize2,
  MessageSquare,
  Mic,
  RotateCcw,
  Settings2,
  Zap,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useState } from "react";
import { LogoMark } from "@/components/brand/v-logo";
import { overlayTextShadow } from "@/components/compact/compactTextStyles";
import { Button } from "@/components/ui/button";
import { formatShortcut } from "@/components/ui/Kbd";
import { LevelMeter } from "@/components/ui/LevelMeter";
import type { useAskMic } from "@/hooks/useAskMic";
import type { useMicPushToTalk } from "@/hooks/useMicPushToTalk";
import { FLAGS } from "@/lib/types";
import { cn } from "@/lib/utils";
import { LoadingDots } from "./LoadingDots";

const RecorderTranscriber = dynamic(() => import("@/components/recorder"), {
  ssr: false,
  loading: () => (
    <div className="inline-flex h-7 w-20 rounded-md border border-border-subtle bg-surface-inset animate-skeleton" />
  ),
});

interface CompactToolbarProps {
  askMic: ReturnType<typeof useAskMic>;
  ptt: ReturnType<typeof useMicPushToTalk>;
  isLoading: boolean;
  isAskBusy?: boolean;
  activeFlag: FLAGS | null;
  transcribedText: string;
  attachedImages: string[];
  maxImages: number;
  isElectron: boolean;
  isCapturing: boolean;
  askMode: boolean;
  showContext: boolean;
  hasContextAttached?: boolean;
  hasOutput: boolean;
  outputCollapsed: boolean;
  completion: string;
  autoAnswer: boolean;
  autoAnswerStatus: "off" | "listening" | "speaking" | "thinking";
  onToggleAutoAnswer: () => void;
  onGenerate: (flag: FLAGS) => void;
  onStop: () => void;
  onCaptureScreen: () => void;
  onToggleAskMode: () => void;
  onToggleContext: () => void;
  onToggleOutputCollapsed: () => void;
  onSave: () => Promise<boolean> | boolean | void;
  onClearTranscription: () => void;
  onClearAll: () => void;
  onExitCompact?: () => void;
}

export function CompactToolbar({
  askMic,
  ptt,
  isLoading,
  isAskBusy = isLoading,
  activeFlag,
  transcribedText,
  attachedImages,
  maxImages,
  isElectron,
  isCapturing,
  askMode,
  showContext,
  hasContextAttached = false,
  hasOutput,
  outputCollapsed,
  completion,
  autoAnswer,
  autoAnswerStatus,
  onToggleAutoAnswer,
  onGenerate,
  onStop,
  onCaptureScreen,
  onToggleAskMode,
  onToggleContext,
  onToggleOutputCollapsed,
  onSave,
  onClearTranscription,
  onClearAll,
  onExitCompact,
}: CompactToolbarProps) {
  const [saved, setSaved] = useState(false);
  const handleSaveClick = useCallback(async () => {
    if (!completion.trim()) return;
    const ok = await onSave();
    if (ok !== false) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    }
  }, [completion, onSave]);

  const collapsedTranscript = transcribedText.replace(/\s+/g, " ").trim();

  return (
    <div
      data-clickable
      data-window-chrome
      className="app-toolbar flex items-center gap-1.5 px-2.5 py-1.5"
    >
      {!isElectron && <LogoMark size="xs" className="mr-0.5" />}
      <RecorderTranscriber compact />

      <button
        type="button"
        aria-pressed={autoAnswer}
        onClick={onToggleAutoAnswer}
        title={
          autoAnswer
            ? "Hands-free Auto-Answer ON"
            : "Enable hands-free Auto-Answer (VAD)"
        }
        className={cn(
          "inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer",
          autoAnswer
            ? autoAnswerStatus === "thinking"
              ? "border-info/35 bg-info/15 text-info"
              : "border-accent/35 bg-accent-muted text-accent-text"
            : "border-border-subtle bg-surface-overlay text-text-secondary hover:text-text-primary",
        )}
      >
        <span
          aria-hidden
          className={cn(
            "h-1.5 w-1.5 rounded-full",
            !autoAnswer
              ? "bg-text-tertiary"
              : autoAnswerStatus === "thinking"
                ? "animate-pulse bg-info"
                : autoAnswerStatus === "speaking"
                  ? "animate-pulse bg-accent"
                  : "bg-accent",
          )}
        />
        <span>Auto</span>
      </button>

      <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden />

      <Button
        type="button"
        size="sm"
        onClick={() =>
          isLoading && activeFlag === FLAGS.COPILOT
            ? onStop()
            : onGenerate(FLAGS.COPILOT)
        }
        disabled={
          (!isLoading && !transcribedText.trim()) ||
          (isLoading && activeFlag !== FLAGS.COPILOT)
        }
        title={
          isLoading && activeFlag === FLAGS.COPILOT
            ? "Stop generating"
            : transcribedText.trim()
              ? `Generate copilot answer (${formatShortcut(["Mod", "Enter"])})`
              : "Start transcription first"
        }
        className={cn(
          "h-7 gap-1.5 rounded-md px-2.5 text-[11px] font-medium",
          isLoading && activeFlag === FLAGS.COPILOT
            ? "border border-info/25 bg-info/10 text-info hover:bg-info/15"
            : "",
        )}
        variant={
          isLoading && activeFlag === FLAGS.COPILOT ? "secondary" : "default"
        }
      >
        {isLoading && activeFlag === FLAGS.COPILOT ? (
          <LoadingDots color="bg-info" />
        ) : (
          <>
            <Zap className="h-3 w-3" />
            <span className="hidden sm:inline">Answer</span>
          </>
        )}
      </Button>

      <Button
        type="button"
        size="sm"
        onClick={() =>
          isLoading && activeFlag === FLAGS.SUMMARIZER
            ? onStop()
            : onGenerate(FLAGS.SUMMARIZER)
        }
        disabled={
          (!isLoading && !transcribedText.trim()) ||
          (isLoading && activeFlag !== FLAGS.SUMMARIZER)
        }
        title={
          isLoading && activeFlag === FLAGS.SUMMARIZER
            ? "Stop summarizing"
            : transcribedText.trim()
              ? `Summarize transcription (${formatShortcut(["Mod", "Shift", "Enter"])})`
              : "Start transcription first"
        }
        className={cn(
          "h-7 gap-1.5 rounded-md border px-2.5 text-[11px] font-medium",
          isLoading && activeFlag === FLAGS.SUMMARIZER
            ? "border-info/25 bg-info/10 text-info hover:bg-info/15"
            : "border-border-default bg-surface-overlay text-text-primary hover:bg-surface-active disabled:opacity-50",
        )}
        variant="secondary"
      >
        {isLoading && activeFlag === FLAGS.SUMMARIZER ? (
          <LoadingDots color="bg-info" />
        ) : (
          <>
            <FileText className="h-3 w-3" />
            <span className="hidden sm:inline">Summarize</span>
          </>
        )}
      </Button>

      <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onToggleAskMode}
        title={
          askMode
            ? `Hide Ask input (${formatShortcut(["Alt", "A"])})`
            : `Show Ask input (${formatShortcut(["Alt", "A"])})`
        }
        className={cn(
          "h-7 gap-1.5 rounded-md border px-2 text-[11px] font-medium",
          askMode
            ? "border-accent/30 bg-accent-muted text-accent-text"
            : "border-transparent text-text-secondary hover:border-border-subtle hover:bg-surface-overlay hover:text-text-primary",
        )}
      >
        <MessageSquare className="h-3 w-3" />
        <span className="hidden sm:inline">Ask AI</span>
      </Button>

      <button
        type="button"
        {...ptt.pointerHandlers}
        {...ptt.keyboardHandlers}
        disabled={isAskBusy}
        aria-label="Tap to start recording, hold to push-to-talk"
        aria-pressed={askMic.state === "recording"}
        title={
          askMic.state === "recording"
            ? ptt.isTapLocked
              ? `Tap to stop & send (or ${formatShortcut(["Space"])})`
              : "Release to send"
            : `Tap to start · Hold to push-to-talk (${formatShortcut(["Space"])})`
        }
        className={cn(
          "relative flex h-7 shrink-0 items-center gap-1 rounded-md px-2 transition-all select-none touch-none cursor-pointer",
          askMic.state === "recording"
            ? ptt.isTapLocked
              ? "bg-destructive-muted text-destructive ring-2 ring-destructive/40"
              : "bg-destructive-muted text-destructive ring-2 ring-destructive/25"
            : askMic.state === "fetching-key" || askMic.state === "connecting"
              ? "animate-recording-pulse border border-accent/25 bg-accent-muted text-accent-text"
              : "border border-transparent text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
        )}
      >
        <Mic className="h-3.5 w-3.5" />
        {askMic.state === "recording" && (
          <LevelMeter
            level={askMic.level}
            bars={3}
            activeClassName="bg-destructive"
            inactiveClassName="bg-destructive/25"
            className="h-3"
          />
        )}
      </button>

      {isElectron && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onCaptureScreen}
          disabled={
            isAskBusy || isCapturing || attachedImages.length >= maxImages
          }
          aria-label="Attach screenshot for Ask AI"
          title={
            attachedImages.length >= maxImages
              ? `Maximum ${maxImages} screenshots attached`
              : `Screenshot for Ask AI (${formatShortcut(["Mod", "Shift", "1"])})${attachedImages.length > 0 ? ` — ${attachedImages.length}/${maxImages}` : ""}`
          }
          className={cn(
            "relative h-7 w-7 shrink-0 rounded-md p-0",
            isCapturing
              ? "animate-recording-pulse text-accent-text"
              : attachedImages.length > 0
                ? "border border-accent/25 bg-accent-muted text-accent-text"
                : "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
          )}
        >
          <Camera className="h-3.5 w-3.5" />
          {attachedImages.length > 0 && (
            <span className="absolute -right-1 -top-1 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-accent px-0.5 text-[10px] font-bold text-accent-foreground">
              {attachedImages.length}
            </span>
          )}
        </Button>
      )}

      <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => void handleSaveClick()}
        disabled={!completion.trim()}
        title={saved ? "Saved to notes" : "Save answer to notes"}
        aria-label={saved ? "Saved to notes" : "Save answer to notes"}
        className="h-7 w-7 rounded-md p-0 text-text-secondary hover:bg-accent-muted hover:text-accent-text disabled:opacity-35"
      >
        {saved ? (
          <Check className="h-3.5 w-3.5 text-accent-text" />
        ) : (
          <BookmarkPlus className="h-3.5 w-3.5" />
        )}
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onToggleContext}
        aria-label={showContext ? "Hide context" : "Edit context"}
        title={
          showContext
            ? "Hide context"
            : hasContextAttached
              ? "Edit context (resume/JD attached)"
              : "Edit context"
        }
        className={cn(
          "relative h-7 w-7 rounded-md p-0",
          showContext
            ? "bg-accent-muted text-accent-text"
            : "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
        )}
      >
        <Settings2 className="w-3.5 h-3.5" />
        {hasContextAttached && (
          <span
            className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-info ring-2 ring-surface-raised"
            aria-hidden="true"
          />
        )}
      </Button>

      <div className="flex-1" />

      {collapsedTranscript && !hasOutput && (
        <span
          className={`hidden max-w-[32ch] truncate text-[10px] italic text-text-tertiary sm:inline ${overlayTextShadow}`}
          title={transcribedText}
        >
          {collapsedTranscript.length > 40
            ? `${collapsedTranscript.slice(0, 40)}…`
            : collapsedTranscript}
        </span>
      )}

      {transcribedText.trim() && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClearTranscription}
          title="Clear transcription"
          aria-label="Clear transcription"
          className="h-7 w-7 rounded-md p-0 text-text-tertiary hover:bg-info/10 hover:text-info"
        >
          <Eraser className="w-3.5 h-3.5" />
        </Button>
      )}

      {hasOutput && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onToggleOutputCollapsed}
          title={outputCollapsed ? "Show answer" : "Hide answer"}
          className="h-7 w-7 rounded-md p-0 text-text-tertiary hover:bg-surface-overlay hover:text-text-primary"
        >
          {outputCollapsed ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5" />
          )}
        </Button>
      )}

      {(hasOutput || transcribedText) && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClearAll}
          title="Start new session (clears transcript, outputs & chat)"
          aria-label="Start new session"
          className="h-7 gap-1 rounded-md px-1.5 text-text-tertiary hover:bg-destructive-muted hover:text-destructive"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span className="hidden lg:inline text-[10px] font-medium">New</span>
        </Button>
      )}

      {!isElectron && onExitCompact && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onExitCompact}
          title="Exit compact mode (full layout)"
          className="h-7 gap-1 rounded-md px-2 text-accent-text hover:bg-accent-muted"
        >
          <Maximize2 className="w-3.5 h-3.5" />
          <span className="text-[10px] font-medium">Full</span>
        </Button>
      )}
    </div>
  );
}
