"use client";

/** The compact toolbar — the visible strip when no answer has been
 *  requested. Pure presentational: every callback and piece of state
 *  is supplied by the parent CompactCopilot. */

import {
  ArrowRight,
  BookmarkPlus,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Eraser,
  FileText,
  MessageSquare,
  Mic,
  PanelTopOpen,
} from "lucide-react";
import dynamic from "next/dynamic";
import { memo, useCallback, useMemo, useState } from "react";
import { LogoMark } from "@/components/brand/v-logo";
import { AutoAnswerToggle } from "@/components/copilot/AutoAnswerToggle";
import { InlineConfirmReset } from "@/components/copilot/InlineConfirmReset";
import { overlayTextShadow } from "@/components/compact/compactTextStyles";
import { Button } from "@/components/ui/button";
import { formatShortcut } from "@/components/ui/Kbd";
import { LevelMeter } from "@/components/ui/LevelMeter";
import type { useAskMic } from "@/hooks/useAskMic";
import type { useMicPushToTalk } from "@/hooks/useMicPushToTalk";
import { FLAGS } from "@/lib/types";
import { cn } from "@/lib/utils";
import { LoadingDots } from "./LoadingDots";
import type { CompactOutputMode } from "./OutputPanel";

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
  /** Combined transcript text (optional legacy prop; prefer split finalizedText + interimSystemText). */
  transcribedText?: string;
  finalizedText?: string;
  interimSystemText?: string;
  hasTranscript?: boolean;
  attachedImages: string[];
  maxImages: number;
  isElectron: boolean;
  isCapturing: boolean;
  askMode: boolean;
  showContext: boolean;
  hasContextAttached?: boolean;
  activeProfileName?: string;
  hasOutput: boolean;
  outputCollapsed: boolean;
  showTranscriptPreview?: boolean;
  onExpandTranscript?: () => void;
  outputMode?: CompactOutputMode;
  canSave: boolean;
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

export const CompactToolbar = memo(function CompactToolbar({
  askMic,
  ptt,
  isLoading,
  isAskBusy = isLoading,
  activeFlag,
  transcribedText,
  finalizedText = "",
  interimSystemText = "",
  hasTranscript,
  attachedImages,
  maxImages,
  isElectron,
  isCapturing,
  askMode,
  showContext,
  hasContextAttached = false,
  activeProfileName,
  hasOutput,
  outputCollapsed,
  showTranscriptPreview,
  onExpandTranscript,
  outputMode = "transcript",
  canSave,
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
    if (!canSave) return;
    const ok = await onSave();
    if (ok !== false) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    }
  }, [canSave, onSave]);

  const saveLabel = saved
    ? "Saved to notes"
    : outputMode === "chat"
      ? "Save Ask AI chat to notes"
      : "Save answer to notes";

  const hasTranscriptText = useMemo(() => {
    if (typeof hasTranscript === "boolean") return hasTranscript;
    if (typeof transcribedText === "string") {
      return transcribedText.trim().length > 0;
    }
    return (
      finalizedText.trim().length > 0 || interimSystemText.trim().length > 0
    );
  }, [finalizedText, hasTranscript, interimSystemText, transcribedText]);

  const collapsedTranscript = useMemo(() => {
    const rawPreview =
      typeof transcribedText === "string"
        ? transcribedText.slice(0, 120)
        : finalizedText
          ? finalizedText.length >= 120
            ? finalizedText.slice(0, 120)
            : interimSystemText
              ? `${finalizedText} ${interimSystemText.slice(0, 120)}`
              : finalizedText
          : interimSystemText.slice(0, 120);
    return rawPreview.replace(/\s+/g, " ").trim();
  }, [finalizedText, interimSystemText, transcribedText]);

  const transcriptTooltip = useMemo(() => {
    if (typeof transcribedText === "string") return transcribedText;
    if (finalizedText && interimSystemText) {
      return finalizedText.length > 200
        ? `${finalizedText.slice(0, 200)}…`
        : `${finalizedText} ${interimSystemText}`;
    }
    const single = finalizedText || interimSystemText;
    return single.length > 200 ? `${single.slice(0, 200)}…` : single;
  }, [finalizedText, interimSystemText, transcribedText]);

  return (
    <div
      data-clickable
      data-window-chrome
      className="app-toolbar flex items-center gap-1.5 px-2.5 py-1.5"
    >
      {!isElectron && <LogoMark size="xs" className="mr-0.5" />}
      <RecorderTranscriber compact />

      <AutoAnswerToggle
        compact
        enabled={autoAnswer}
        status={autoAnswerStatus}
        onToggle={onToggleAutoAnswer}
      />

      <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden />

      <button
        type="button"
        onClick={() =>
          isLoading && activeFlag === FLAGS.COPILOT
            ? onStop()
            : onGenerate(FLAGS.COPILOT)
        }
        disabled={
          (!isLoading && !hasTranscriptText) ||
          (isLoading && activeFlag !== FLAGS.COPILOT)
        }
        title={
          isLoading && activeFlag === FLAGS.COPILOT
            ? `Stop generating (${formatShortcut(["Mod", "Shift", "G"])})`
            : hasTranscriptText
              ? `Answer the latest question (${formatShortcut(["Mod", "Shift", "G"])} global · ${formatShortcut(["Mod", "Enter"])})`
              : `Start transcription first (${formatShortcut(["Mod", "Shift", "L"])})`
        }
        aria-label={
          isLoading && activeFlag === FLAGS.COPILOT
            ? "Stop generating answer"
            : "Answer"
        }
        className={cn(
          "inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-md border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isLoading && activeFlag === FLAGS.COPILOT
            ? "border-info/30 bg-info/15 text-info hover:bg-info/20 cursor-pointer"
            : "border-accent/30 bg-accent-muted text-accent-text hover:bg-accent/20 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer",
        )}
      >
        {isLoading && activeFlag === FLAGS.COPILOT ? (
          <LoadingDots color="bg-info" />
        ) : (
          <>
            <span className="hidden sm:inline">Answer</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() =>
          isLoading && activeFlag === FLAGS.SUMMARIZER
            ? onStop()
            : onGenerate(FLAGS.SUMMARIZER)
        }
        disabled={
          (!isLoading && !hasTranscriptText) ||
          (isLoading && activeFlag !== FLAGS.SUMMARIZER)
        }
        title={
          isLoading && activeFlag === FLAGS.SUMMARIZER
            ? `Stop summarizing (${formatShortcut(["Mod", "Shift", "S"])})`
            : hasTranscriptText
              ? `Summarize full transcript into notes (${formatShortcut(["Mod", "Shift", "S"])} global · ${formatShortcut(["Mod", "Shift", "Enter"])})`
              : `Start transcription first to summarize (${formatShortcut(["Mod", "Shift", "L"])})`
        }
        aria-label={
          isLoading && activeFlag === FLAGS.SUMMARIZER
            ? "Stop summarizing"
            : "Summary"
        }
        className={cn(
          "inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isLoading && activeFlag === FLAGS.SUMMARIZER
            ? "border-info/30 bg-info/15 text-info hover:bg-info/20 cursor-pointer"
            : hasTranscriptText && !isLoading
              ? "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary cursor-pointer"
              : "border-border-subtle bg-surface-overlay/45 text-text-tertiary cursor-not-allowed",
        )}
      >
        {isLoading && activeFlag === FLAGS.SUMMARIZER ? (
          <LoadingDots color="bg-info" />
        ) : (
          <>
            <FileText className="h-3 w-3" aria-hidden="true" />
            <span className="hidden sm:inline">Summary</span>
          </>
        )}
      </button>

      <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden="true" />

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
        aria-label={askMode ? "Hide Ask AI" : "Ask AI"}
        aria-expanded={askMode}
        className={cn(
          "h-7 gap-1.5 rounded-md border px-2 text-[11px] font-medium",
          askMode
            ? "border-accent/30 bg-accent-muted text-accent-text"
            : "border-transparent text-text-secondary hover:border-border-subtle hover:bg-surface-overlay hover:text-text-primary",
        )}
      >
        <MessageSquare className="h-3 w-3" aria-hidden="true" />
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
              ? `Tap to stop & send (${formatShortcut(["Mod", "Shift", "M"])} global or ${formatShortcut(["Ctrl", "Space"])})`
              : "Release to send"
            : `Tap to start · Hold to push-to-talk (${formatShortcut(["Mod", "Shift", "M"])} global · ${formatShortcut(["Ctrl", "Space"])})`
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
        <Mic className="h-3.5 w-3.5" aria-hidden="true" />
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
          <Camera className="h-3.5 w-3.5" aria-hidden="true" />
          {attachedImages.length > 0 && (
            <span className="absolute -right-1 -top-1 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-accent px-0.5 text-[10px] font-bold text-accent-foreground">
              {attachedImages.length}
            </span>
          )}
        </Button>
      )}

      <span className="h-4 w-px shrink-0 bg-border-subtle" aria-hidden="true" />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => void handleSaveClick()}
        disabled={!canSave}
        title={saveLabel}
        aria-label={saveLabel}
        className="h-7 w-7 rounded-md p-0 text-text-secondary hover:bg-accent-muted hover:text-accent-text disabled:opacity-35"
      >
        {saved ? (
          <Check className="h-3.5 w-3.5 text-accent-text" aria-hidden="true" />
        ) : (
          <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onToggleContext}
        aria-label={showContext ? "Hide context" : "Edit context"}
        aria-expanded={showContext}
        title={
          showContext
            ? "Hide context"
            : activeProfileName?.trim()
              ? `Context: ${activeProfileName.trim()}${hasContextAttached ? " (resume/JD attached)" : ""}`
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
        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
        {hasContextAttached && (
          <span
            className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-info ring-2 ring-surface-raised"
            aria-hidden="true"
          />
        )}
      </Button>

      <div className="flex-1" />

      {collapsedTranscript &&
        (showTranscriptPreview ?? !hasOutput) &&
        (onExpandTranscript ? (
          <button
            type="button"
            onClick={onExpandTranscript}
            className={`hidden max-w-[32ch] truncate text-[10px] italic text-text-tertiary transition-colors hover:text-text-secondary sm:inline cursor-pointer ${overlayTextShadow}`}
            title={`${transcriptTooltip}\n\nClick to expand live transcript`}
            aria-label="Expand live transcript"
          >
            {collapsedTranscript.length > 40
              ? `${collapsedTranscript.slice(0, 40)}…`
              : collapsedTranscript}
          </button>
        ) : (
          <span
            className={`hidden max-w-[32ch] truncate text-[10px] italic text-text-tertiary sm:inline ${overlayTextShadow}`}
            title={transcriptTooltip}
          >
            {collapsedTranscript.length > 40
              ? `${collapsedTranscript.slice(0, 40)}…`
              : collapsedTranscript}
          </span>
        ))}

      {hasTranscriptText && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClearTranscription}
          title="Clear transcription"
          aria-label="Clear transcription"
          className="h-7 w-7 rounded-md p-0 text-text-tertiary hover:bg-info/10 hover:text-info"
        >
          <Eraser className="w-3.5 h-3.5" aria-hidden="true" />
        </Button>
      )}

      {hasOutput && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onToggleOutputCollapsed}
          title={outputCollapsed ? "Show answer" : "Hide answer"}
          aria-label={outputCollapsed ? "Show answer" : "Hide answer"}
          aria-expanded={!outputCollapsed}
          className="h-7 w-7 rounded-md p-0 text-text-tertiary hover:bg-surface-overlay hover:text-text-primary"
        >
          {outputCollapsed ? (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </Button>
      )}

      {(hasOutput || hasTranscriptText) && (
        <InlineConfirmReset
          size="compact"
          onConfirm={onClearAll}
          title="Start new session (clears transcript, outputs & chat)"
          ariaLabel="Start new session"
        />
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
          <PanelTopOpen className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="text-[10px] font-medium">Full</span>
        </Button>
      )}
    </div>
  );
});
