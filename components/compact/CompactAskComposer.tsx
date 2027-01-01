"use client";

/** Inline Ask AI composer — single row under the toolbar.
 *  Copilot/Summarize stay in the toolbar above; this is for typed/chat Ask AI. */

import { ImageIcon, Plus, Send, X } from "lucide-react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import type { RefObject } from "react";
import { AskListeningBanner } from "@/components/ask/AskListeningBanner";
import { ScreenshotIntentChips } from "@/components/ask/ScreenshotIntentChips";
import { overlayInput } from "@/components/compact/compactTextStyles";
import type { useAskChat } from "@/hooks/useAskChat";
import type { useAskMic } from "@/hooks/useAskMic";
import type { useMicPushToTalk } from "@/hooks/useMicPushToTalk";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { formatShortcut, Kbd } from "@/components/ui/Kbd";
import { cn } from "@/lib/utils";
import {
  DEFAULT_SCREENSHOT_INTENT_ID,
  type ScreenshotIntentId,
} from "@/lib/vision-screenshot";
import type { CompactOutputMode } from "./OutputPanel";

interface CompactAskComposerProps {
  askInput: string;
  setAskInput: (value: string) => void;
  askInputRef: RefObject<HTMLInputElement | null>;
  attachedImages: string[];
  removeImageAt: (index: number) => void;
  clearAttachedImages: () => void;
  maxImages: number;
  screenshotIntent?: ScreenshotIntentId;
  onSelectScreenshotIntent?: (intent: ScreenshotIntentId) => void;
  chat: ReturnType<typeof useAskChat>;
  askMic: ReturnType<typeof useAskMic>;
  ptt: ReturnType<typeof useMicPushToTalk>;
  isLoading: boolean;
  isElectron?: boolean;
  isStealth?: boolean;
  setOutputMode: (mode: CompactOutputMode) => void;
  submitAskInput: (textOverride?: string) => void | Promise<void>;
}

export function CompactAskComposer({
  askInput,
  setAskInput,
  askInputRef,
  attachedImages,
  removeImageAt,
  clearAttachedImages,
  maxImages,
  screenshotIntent = DEFAULT_SCREENSHOT_INTENT_ID,
  onSelectScreenshotIntent,
  chat,
  askMic,
  ptt,
  isLoading,
  isElectron = false,
  isStealth = false,
  setOutputMode,
  submitAskInput,
}: CompactAskComposerProps) {
  const showListening =
    askMic.state === "recording" ||
    askMic.state === "fetching-key" ||
    askMic.state === "connecting";

  return (
    <div
      data-clickable
      className="app-toolbar flex flex-col gap-1.5 border-t border-border-subtle/40 px-2.5 py-1.5"
    >
      {chat.messages.length > 0 && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] tabular-nums text-text-tertiary">
            Ask AI · {Math.ceil(chat.messages.length / 2)} turn
            {chat.messages.length > 2 ? "s" : ""}
          </span>
          <button
            type="button"
            onClick={() => {
              chat.reset();
              setAskInput("");
              clearAttachedImages();
              setOutputMode("chat");
              trackAnalyticsEvent("ask_new_chat", { surface: "compact" });
            }}
            title={`New chat (${formatShortcut(["Mod", "Shift", "N"])})`}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-tertiary transition-colors hover:bg-accent-muted hover:text-accent-text"
          >
            <Plus className="h-2.5 w-2.5" aria-hidden="true" />
            New chat
          </button>
        </div>
      )}

      {showListening && (
        <AskListeningBanner askMic={askMic} ptt={ptt} density="compact" />
      )}

      {attachedImages.length > 0 && (
        <div className="flex items-center gap-2">
          <div className="custom-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto pt-2 pr-1">
            <div className="flex shrink-0 items-center gap-2.5">
              {attachedImages.map((src, idx) => (
                <div
                  key={`${src.length}-${src.slice(-32)}`}
                  className="relative shrink-0"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={src}
                    alt={`Attached screenshot ${idx + 1}`}
                    className="h-8 w-12 rounded border border-border-subtle object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => removeImageAt(idx)}
                    aria-label={`Remove screenshot ${idx + 1}`}
                    className="absolute -right-2 -top-2 inline-flex h-6 w-6 items-center justify-center rounded-full border border-border-subtle bg-surface-raised text-text-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
            {onSelectScreenshotIntent && (
              <>
                <div
                  className="h-4 w-px shrink-0 bg-border-subtle"
                  aria-hidden="true"
                />
                <ScreenshotIntentChips
                  selectedIntent={screenshotIntent}
                  onSelectIntent={onSelectScreenshotIntent}
                  disabled={isLoading || chat.isStreaming}
                  density="compact"
                />
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[10px] tabular-nums text-accent-text">
              <ImageIcon className="h-3 w-3" aria-hidden="true" />
              {attachedImages.length}/{maxImages}
            </span>
            {isElectron && (
              <>
                <button
                  type="button"
                  disabled={isLoading || chat.isStreaming}
                  onClick={() => void submitAskInput()}
                  title={`Solve queued screenshots (${formatShortcut(["Mod", "Shift", "Enter"])})`}
                  className="inline-flex items-center gap-1 rounded border border-accent/30 bg-accent-muted/70 px-1.5 py-0.5 text-[10px] font-medium text-accent-text transition-colors hover:bg-accent-muted disabled:opacity-50"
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
                  disabled={isLoading || chat.isStreaming}
                  onClick={clearAttachedImages}
                  title={`Clear queued screenshots (${formatShortcut(["Mod", "Shift", "Backspace"])})`}
                  className="inline-flex items-center gap-1 rounded border border-border-subtle bg-surface-elevated/80 px-1.5 py-0.5 text-[10px] font-medium text-text-secondary transition-colors hover:text-text-primary disabled:opacity-50"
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

      <FormField
        id="compact-ask-input"
        label="Ask AI question"
        hideLabel
        error={askMic.error}
        errorClassName="text-[10px]"
        className="space-y-1.5"
      >
        {(fieldProps) => (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void submitAskInput();
            }}
          >
            <input
              ref={askInputRef}
              {...fieldProps}
              name="compactQuestion"
              type="text"
              value={askInput}
              onChange={(e) => setAskInput(e.target.value)}
              placeholder={
                askMic.state === "recording"
                  ? "Listening… speak your question"
                  : attachedImages.length > 0
                    ? "Add a question (optional) or Enter…"
                    : "Ask the AI anything…"
              }
              autoFocus={!isStealth}
              className={cn(
                "h-7 min-w-0 flex-1 rounded-md border px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-ring",
                overlayInput,
              )}
            />
            <Button
              type="submit"
              size="sm"
              disabled={
                (!askInput.trim() && attachedImages.length === 0) ||
                isLoading ||
                chat.isStreaming
              }
              title="Send (Enter)"
              aria-label="Send"
              variant="default"
              className="h-7 shrink-0 gap-1 px-2.5 text-[11px] font-medium"
            >
              <Send className="h-3 w-3" aria-hidden="true" />
              <span className="hidden sm:inline">Send</span>
            </Button>
          </form>
        )}
      </FormField>
    </div>
  );
}
