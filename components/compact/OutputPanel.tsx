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

import { AlertTriangle, CornerDownRight, FileText, X } from "lucide-react";
import type { ReactNode } from "react";
import {
  compactTextSurface,
  overlayErrorBlock,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import { TurnStepper } from "@/components/copilot/TurnStepper";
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
  errorVariant?: "error" | "warning";
  errorAction?: ReactNode;
  activeFlag: FLAGS | null;
  focusedQuestion?: string;
  isSummary?: boolean;
  turnsCount?: number;
  activeTurnIndex?: number;
  canGoPrevTurn?: boolean;
  canGoNextTurn?: boolean;
  onPrevTurn?: () => void;
  onNextTurn?: () => void;
  onDismissError?: () => void;
  chatUserLabel?: string;
}

function InlineError({
  message,
  onDismiss,
  variant = "error",
  action,
}: {
  message: string;
  onDismiss?: () => void;
  variant?: "error" | "warning";
  action?: ReactNode;
}) {
  const isWarning = variant === "warning";
  return (
    <div
      data-clickable
      role="alert"
      className={
        isWarning
          ? "flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-[11px] text-warning backdrop-blur-[2px]"
          : `flex items-start justify-between gap-2 px-2 py-1.5 text-[11px] text-destructive ${overlayErrorBlock}`
      }
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {isWarning && (
          <AlertTriangle
            className="h-3 w-3 shrink-0 text-warning"
            aria-hidden
          />
        )}
        <span className="min-w-0 break-words">{message}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {action}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={isWarning ? "Dismiss warning" : "Dismiss error"}
            title={isWarning ? "Dismiss warning" : "Dismiss error"}
            className={
              isWarning
                ? "-mr-0.5 shrink-0 cursor-pointer rounded p-0.5 text-warning/80 transition-colors hover:bg-warning/15 hover:text-warning"
                : "-mr-0.5 shrink-0 cursor-pointer rounded p-0.5 text-destructive/80 transition-colors hover:bg-destructive-muted hover:text-destructive"
            }
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}

export function OutputPanel({
  outputMode,
  chatMessages,
  chatError,
  chatIsStreaming,
  completion,
  error,
  errorVariant = "error",
  errorAction,
  activeFlag,
  focusedQuestion,
  isSummary = false,
  turnsCount = 0,
  activeTurnIndex = 0,
  canGoPrevTurn = false,
  canGoNextTurn = false,
  onPrevTurn,
  onNextTurn,
  onDismissError,
  chatUserLabel,
}: OutputPanelProps) {
  return (
    <div
      data-clickable
      data-copilot-scroll
      className="custom-scrollbar scroll-fade-y min-h-[96px] flex-1 overflow-y-auto border-t border-border-subtle/40 px-3 py-2"
    >
      {outputMode === "chat" ? (
        <div data-clickable className="flex flex-col gap-2">
          {(chatError || error) && (
            <InlineError
              message={(chatError ?? error)!}
              variant={chatError ? "error" : errorVariant}
              action={chatError ? undefined : errorAction}
              onDismiss={onDismissError}
            />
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
        <InlineError
          message={error}
          variant={errorVariant}
          action={errorAction}
          onDismiss={onDismissError}
        />
      ) : completion ? (
        <div
          data-clickable
          className={`rounded-lg px-2.5 py-1.5 text-xs leading-relaxed text-text-primary ${compactTextSurface} ${overlayTextShadow}`}
        >
          {(isSummary || focusedQuestion?.trim() || turnsCount > 0) && (
            <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-border-subtle/50 pb-1 text-[10px] text-text-secondary">
              <div className="flex min-w-0 items-center gap-1.5">
                {isSummary ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded border border-info/30 bg-info/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] text-info">
                    <FileText className="h-2.5 w-2.5" aria-hidden />
                    Call summary
                  </span>
                ) : (
                  focusedQuestion?.trim() && (
                    <>
                      <CornerDownRight
                        className="h-2.5 w-2.5 shrink-0 text-accent-text"
                        aria-hidden
                      />
                      <span
                        className="min-w-0 truncate"
                        title={focusedQuestion}
                      >
                        {focusedQuestion}
                      </span>
                    </>
                  )
                )}
              </div>
              {turnsCount > 0 && onPrevTurn && onNextTurn && (
                <TurnStepper
                  compact
                  turnsCount={turnsCount}
                  activeTurnIndex={activeTurnIndex}
                  canGoPrev={canGoPrevTurn}
                  canGoNext={canGoNextTurn}
                  onPrev={onPrevTurn}
                  onNext={onNextTurn}
                />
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
