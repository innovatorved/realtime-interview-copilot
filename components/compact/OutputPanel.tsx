"use client";

/** The answer panel rendered beneath the toolbar.
 *
 *  Pure presentational. Renders one of:
 *    - the multi-turn chat thread (with an inline, dismissable error row)
 *    - a single-shot error message
 *    - the rendered markdown for a transcript-driven completion (with optional
 *      focused question banner & turn history stepper)
 *    - a "generating…" indicator with the appropriate copy
 */

import { ChevronLeft, ChevronRight, CornerDownRight, X } from "lucide-react";
import {
  compactTextSurface,
  overlayErrorBlock,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import SafeMarkdown from "@/components/SafeMarkdown";
import { ChatThread } from "@/components/ui/ChatThread";
import type { ChatMessage } from "@/hooks/useAskChat";
import { FLAGS } from "@/lib/types";

export type CompactOutputMode = "transcript" | "chat";

interface OutputPanelProps {
  outputMode: CompactOutputMode;
  chatMessages: ChatMessage[];
  chatError: string | null;
  chatIsStreaming: boolean;
  completion: string;
  error: string | null;
  activeFlag: FLAGS | null;
  focusedQuestion?: string;
  turnsCount?: number;
  activeTurnIndex?: number;
  canGoPrevTurn?: boolean;
  canGoNextTurn?: boolean;
  onPrevTurn?: () => void;
  onNextTurn?: () => void;
  onDismissError?: () => void;
  chatUserLabel?: string;
}

export function OutputPanel({
  outputMode,
  chatMessages,
  chatError,
  chatIsStreaming,
  completion,
  error,
  activeFlag,
  focusedQuestion,
  turnsCount = 0,
  activeTurnIndex = 0,
  canGoPrevTurn = false,
  canGoNextTurn = false,
  onPrevTurn,
  onNextTurn,
  onDismissError,
  chatUserLabel,
}: OutputPanelProps) {
  const displayTurnNum =
    turnsCount > 0 ? Math.min(Math.max(activeTurnIndex + 1, 1), turnsCount) : 0;

  return (
    <div
      data-clickable
      className="custom-scrollbar scroll-fade-y min-h-[96px] flex-1 overflow-y-auto border-t border-border-subtle/40 px-3 py-2"
    >
      {outputMode === "chat" ? (
        <div data-clickable className="flex flex-col gap-2">
          {(chatError || error) && (
            <div
              role="alert"
              className={`flex items-start justify-between gap-2 px-2 py-1.5 text-[11px] text-red-300 ${overlayErrorBlock}`}
            >
              <span className="flex-1 min-w-0 break-words">
                {chatError ?? error}
              </span>
              {onDismissError && (
                <button
                  type="button"
                  onClick={onDismissError}
                  aria-label="Dismiss error"
                  title="Dismiss error"
                  className="shrink-0 -mr-0.5 p-0.5 rounded text-red-300/80 hover:text-red-100 hover:bg-red-500/15 transition-colors"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
          {chatMessages.length > 0 ? (
            <ChatThread
              messages={chatMessages}
              density="compact"
              userLabel={chatUserLabel}
            />
          ) : chatIsStreaming ? (
            <div
              className={`inline-flex items-center gap-2 text-xs text-text-primary ${compactTextSurface} ${overlayTextShadow}`}
            >
              <span className="relative flex h-2 w-2" aria-hidden>
                <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
              </span>
              Generating answer…
            </div>
          ) : null}
        </div>
      ) : error ? (
        <div
          data-clickable
          role="alert"
          className={`flex items-start justify-between gap-2 px-2 py-1.5 text-[11px] text-red-300 ${overlayErrorBlock}`}
        >
          <span className="flex-1 min-w-0 break-words">{error}</span>
          {onDismissError && (
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss error"
              title="Dismiss error"
              className="shrink-0 -mr-0.5 p-0.5 rounded text-red-300/80 hover:text-red-100 hover:bg-red-500/15 transition-colors"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      ) : completion ? (
        <div
          data-clickable
          className={`rounded-lg px-2.5 py-1.5 text-xs leading-relaxed text-text-primary ${compactTextSurface} ${overlayTextShadow}`}
        >
          {(focusedQuestion?.trim() || turnsCount > 0) && (
            <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-border-subtle/50 pb-1 text-[10px] text-text-secondary">
              <div className="flex min-w-0 items-center gap-1.5">
                {focusedQuestion?.trim() && (
                  <>
                    <CornerDownRight
                      className="h-2.5 w-2.5 shrink-0 text-accent-text"
                      aria-hidden
                    />
                    <span className="min-w-0 truncate" title={focusedQuestion}>
                      {focusedQuestion}
                    </span>
                  </>
                )}
              </div>
              {turnsCount > 0 && onPrevTurn && onNextTurn && (
                <div className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border-subtle/60 bg-surface-inset/70 px-1 py-0.5">
                  <button
                    type="button"
                    onClick={onPrevTurn}
                    disabled={!canGoPrevTurn}
                    aria-label="Previous answer"
                    className="rounded p-0.5 text-text-secondary hover:text-text-primary disabled:opacity-35 cursor-pointer"
                  >
                    <ChevronLeft className="h-2.5 w-2.5" />
                  </button>
                  <span className="px-1 font-mono text-[9px] tabular-nums text-text-tertiary">
                    {displayTurnNum}/{turnsCount}
                  </span>
                  <button
                    type="button"
                    onClick={onNextTurn}
                    disabled={!canGoNextTurn}
                    aria-label="Next answer"
                    className="rounded p-0.5 text-text-secondary hover:text-text-primary disabled:opacity-35 cursor-pointer"
                  >
                    <ChevronRight className="h-2.5 w-2.5" />
                  </button>
                </div>
              )}
            </div>
          )}
          <div className="prose prose-invert prose-sm max-w-none break-words prose-p:my-1.5 prose-ul:my-1.5 prose-ol:my-1.5 prose-pre:my-2 prose-pre:rounded-md prose-headings:my-2 prose-headings:font-semibold prose-code:text-accent-text prose-code:before:content-none prose-code:after:content-none prose-a:text-accent-text">
            <SafeMarkdown>{completion}</SafeMarkdown>
          </div>
        </div>
      ) : (
        <div
          data-clickable
          className={`inline-flex items-center gap-2 text-xs text-text-primary ${compactTextSurface} ${overlayTextShadow}`}
        >
          <span className="relative flex h-2 w-2" aria-hidden>
            <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
          </span>
          {activeFlag === FLAGS.SUMMARIZER
            ? "Generating summary…"
            : "Generating answer…"}
        </div>
      )}
    </div>
  );
}
