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

import {
  AlertTriangle,
  Check,
  Copy,
  CornerDownRight,
  FileText,
  X,
} from "lucide-react";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  compactTextSurface,
  overlayErrorBlock,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import {
  useCopilotCompletion,
  useCopilotReadAloud,
} from "@/components/CopilotSessionProvider";
import { ReadAloudListenButton } from "@/components/copilot/ReadAloudControls";
import { TurnStepper } from "@/components/copilot/TurnStepper";
import SafeMarkdown from "@/components/SafeMarkdown";
import { AnswerRefinementBar } from "@/components/ui/AnswerRefinementBar";
import { ChatThread } from "@/components/ui/ChatThread";
import { useIsMac } from "@/components/ui/Kbd";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import type { ChatMessage } from "@/hooks/useAskChat";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import { isSettingsRelatedError } from "@/lib/api-errors";
import { copyToClipboard } from "@/lib/browser-utils";
import { resolveOutputPanelViewState } from "@/lib/output-view-state";
import type { RefinementPreset } from "@/lib/refinement-presets";
import type { FLAGS } from "@/lib/types";

export type CompactOutputMode = "transcript" | "chat";

interface OutputPanelProps {
  outputMode: CompactOutputMode;
  chatMessages: ChatMessage[];
  chatError: string | null;
  chatIsStreaming: boolean;
  error: string | null;
  errorVariant?: "error" | "warning";
  errorAction?: ReactNode;
  activeFlag: FLAGS | null;
  isLoading?: boolean;
  isRegenerating?: boolean;
  isIncompleteTurn?: boolean;
  focusedQuestion?: string;
  isSummary?: boolean;
  turnsCount?: number;
  activeTurnIndex?: number;
  canGoPrevTurn?: boolean;
  canGoNextTurn?: boolean;
  onPrevTurn?: () => void;
  onNextTurn?: () => void;
  onDismissError?: () => void;
  onRetry?: () => void;
  onRefine?: (preset: RefinementPreset) => void;
  onRegenerate?: () => void;
  canRegenerate?: boolean;
  onChatRefine?: (preset: RefinementPreset) => void;
  onChatRegenerate?: () => void;
  chatCanRegenerate?: boolean;
  onOpenSettings?: () => void;
  chatUserLabel?: string;
}

function InlineError({
  message,
  onDismiss,
  onRetry,
  onOpenSettings,
  variant = "error",
  action,
}: {
  message: string;
  onDismiss?: () => void;
  onRetry?: () => void;
  onOpenSettings?: () => void;
  variant?: "error" | "warning";
  action?: ReactNode;
}) {
  const isWarning = variant === "warning";
  const showSettingsAction = Boolean(
    !isWarning && onOpenSettings && isSettingsRelatedError(message),
  );
  return (
    <div
      data-clickable
      role="alert"
      className={
        isWarning
          ? "flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-[11px] text-warning backdrop-blur-[2px]"
          : `flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 text-[11px] text-destructive ${overlayErrorBlock}`
      }
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <AlertTriangle
          className={
            isWarning
              ? "h-3 w-3 shrink-0 text-warning"
              : "h-3.5 w-3.5 shrink-0 text-destructive"
          }
          aria-hidden
        />
        <span className="min-w-0 flex-1 break-words">{message}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {action}
        {onRetry && (
          <button
            type="button"
            data-clickable
            onClick={onRetry}
            className="h-6 rounded border border-destructive/35 bg-destructive/20 px-2 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/30 cursor-pointer"
          >
            Retry
          </button>
        )}
        {showSettingsAction && (
          <button
            type="button"
            data-clickable
            onClick={onOpenSettings}
            className="h-6 rounded border border-border-subtle/60 bg-surface-raised/70 px-2 text-[11px] font-medium text-text-primary transition-colors hover:bg-surface-raised cursor-pointer"
          >
            Open Settings
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            data-clickable
            onClick={onDismiss}
            aria-label={isWarning ? "Dismiss warning" : "Dismiss error"}
            title={isWarning ? "Dismiss warning" : "Dismiss error"}
            className={
              isWarning
                ? "flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-warning/80 transition-colors hover:bg-warning/15 hover:text-warning"
                : "flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-destructive/80 transition-colors hover:bg-destructive-muted hover:text-destructive"
            }
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}

export const OutputPanel = memo(function OutputPanel({
  outputMode,
  chatMessages,
  chatError,
  chatIsStreaming,
  error,
  errorVariant = "error",
  errorAction,
  activeFlag,
  isLoading = false,
  isRegenerating = false,
  isIncompleteTurn = false,
  focusedQuestion,
  isSummary = false,
  turnsCount = 0,
  activeTurnIndex = 0,
  canGoPrevTurn = false,
  canGoNextTurn = false,
  onPrevTurn,
  onNextTurn,
  onDismissError,
  onRetry,
  onRefine,
  onRegenerate,
  canRegenerate = false,
  onChatRefine,
  onChatRegenerate,
  chatCanRegenerate = false,
  onOpenSettings,
  chatUserLabel,
}: OutputPanelProps) {
  const completion = useCopilotCompletion();
  const { isSupported: readAloudSupported, isSpeaking: isReadAloudSpeaking } =
    useCopilotReadAloud();
  const announce = useLiveAnnouncement();
  const [copied, setCopied] = useState(false);
  const isMac = useIsMac();
  const wasLoadingRef = useRef(isLoading);
  const isStreaming = outputMode === "chat" ? chatIsStreaming : isLoading;
  const hasCompletion = Boolean(completion.trim());
  const lastChatMessage = chatMessages[chatMessages.length - 1];
  const scrollTrigger =
    outputMode === "chat"
      ? `chat:${chatMessages.length}:${lastChatMessage?.id ?? ""}:${lastChatMessage?.text.length ?? 0}:${chatIsStreaming}`
      : `transcript:${completion.length}:${isLoading}`;
  const {
    ref: scrollRef,
    showLatest,
    handleScroll,
    scrollToLatest,
  } = useStickToBottom(scrollTrigger);
  const isElectron =
    typeof window !== "undefined" && Boolean(window.electronAPI);
  const moveShortcutHint = isMac ? "⌘⇧↑↓←→ Move" : "Ctrl+Shift+↑↓←→ Move";
  const showQuestionHeader = Boolean(
    isSummary || focusedQuestion?.trim() || turnsCount > 0,
  );
  const showCompletionHeader = Boolean(showQuestionHeader || hasCompletion);

  useEffect(() => {
    setCopied(false);
  }, [completion]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopyCompletion = useCallback(() => {
    if (!completion.trim()) return;
    void copyToClipboard(completion).then((ok) => {
      if (ok) {
        setCopied(true);
        announce("Output copied to clipboard");
      }
    });
  }, [announce, completion]);
  const viewState = resolveOutputPanelViewState({
    outputMode,
    completion,
    error,
    chatError,
    isLoading,
    chatIsStreaming,
    activeFlag,
    hasChatMessages: chatMessages.length > 0,
  });

  useEffect(() => {
    if (
      outputMode === "transcript" &&
      wasLoadingRef.current &&
      !isLoading &&
      completion.trim()
    ) {
      announce(
        error
          ? "Answer interrupted"
          : isSummary
            ? "Call summary ready"
            : "Answer ready",
      );
    }
    wasLoadingRef.current = isLoading;
  }, [announce, completion, error, isLoading, isSummary, outputMode]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col border-t border-border-subtle/40">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        data-clickable
        data-copilot-scroll
        aria-busy={isStreaming ? "true" : undefined}
        className="custom-scrollbar scroll-fade-y min-h-[96px] flex-1 overflow-y-auto px-3 py-2"
      >
        {viewState.kind === "chat" ? (
          <div data-clickable className="flex flex-col gap-2">
            {viewState.inlineError && (
              <InlineError
                message={viewState.inlineError}
                variant={chatError ? "error" : errorVariant}
                action={chatError ? undefined : errorAction}
                onDismiss={onDismissError}
                onRetry={onRetry}
                onOpenSettings={onOpenSettings}
              />
            )}
            {viewState.body === "chat-thread" ? (
              <ChatThread
                messages={chatMessages}
                density="compact"
                userLabel={chatUserLabel}
                onRefine={onChatRefine}
                onRegenerate={onChatRegenerate}
                canRegenerate={chatCanRegenerate}
                isBusy={isLoading || chatIsStreaming}
                className="compact-scaled-chat"
              />
            ) : viewState.body === "loading" ? (
              <div
                role="status"
                aria-live="polite"
                className={`inline-flex items-center gap-2 text-xs text-text-primary ${compactTextSurface} ${overlayTextShadow}`}
              >
                <span className="relative flex h-2 w-2" aria-hidden>
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
                </span>
                Generating answer…
              </div>
            ) : null}
          </div>
        ) : viewState.kind === "error" ? (
          <div data-clickable className="flex flex-col gap-2">
            {showQuestionHeader && (
              <div
                className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11px] text-text-secondary ${compactTextSurface} ${overlayTextShadow}`}
              >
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
                          className="min-w-0 truncate font-medium text-text-primary"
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
            <InlineError
              message={viewState.message}
              variant={errorVariant}
              action={errorAction}
              onDismiss={onDismissError}
              onRetry={onRetry}
              onOpenSettings={onOpenSettings}
            />
          </div>
        ) : viewState.kind === "completion" ? (
          <div data-clickable className="flex flex-col gap-2">
            {viewState.inlineError && (
              <InlineError
                message={viewState.inlineError}
                variant={errorVariant}
                action={errorAction}
                onDismiss={onDismissError}
                onRetry={onRetry}
                onOpenSettings={onOpenSettings}
              />
            )}
            <div
              data-clickable
              className={`rounded-lg px-2.5 py-1.5 text-xs leading-relaxed text-text-primary ${compactTextSurface} ${overlayTextShadow}`}
            >
              {(showCompletionHeader ||
                isRegenerating ||
                (Boolean(viewState.inlineError) &&
                  errorVariant !== "warning") ||
                isIncompleteTurn ||
                (readAloudSupported &&
                  (completion.trim() || isReadAloudSpeaking))) && (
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
                    {isRegenerating ? (
                      <span
                        role="status"
                        aria-live="polite"
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] text-accent-text"
                      >
                        <span
                          className="h-1.5 w-1.5 animate-recording-pulse rounded-full bg-accent"
                          aria-hidden
                        />
                        Regenerating…
                      </span>
                    ) : (
                      ((Boolean(viewState.inlineError) &&
                        errorVariant !== "warning") ||
                        isIncompleteTurn) && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.05em] text-warning">
                          <AlertTriangle className="h-2.5 w-2.5" aria-hidden />
                          Interrupted
                        </span>
                      )
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {readAloudSupported && (
                      <ReadAloudListenButton compact text={completion} />
                    )}
                    {turnsCount > 0 && onPrevTurn && onNextTurn && (
                      <TurnStepper
                        compact
                        turnsCount={turnsCount}
                        activeTurnIndex={activeTurnIndex}
                        canGoPrev={canGoPrevTurn}
                        canGoNext={canGoNextTurn}
                        onPrev={onPrevTurn}
                        onNext={onNextTurn}
                        isIncomplete={isIncompleteTurn}
                      />
                    )}
                    {hasCompletion && (
                      <button
                        type="button"
                        data-clickable
                        onClick={handleCopyCompletion}
                        title="Copy answer"
                        aria-label={
                          copied ? "Copied to clipboard" : "Copy answer"
                        }
                        className="inline-flex min-h-6 min-w-6 cursor-pointer items-center gap-1 rounded border border-border-subtle bg-surface-raised/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {copied ? (
                          <Check
                            className="h-2.5 w-2.5 shrink-0 text-accent-text"
                            aria-hidden="true"
                          />
                        ) : (
                          <Copy
                            className="h-2.5 w-2.5 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>{copied ? "Copied" : "Copy"}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
              <div className="compact-scaled-prose prose prose-invert prose-sm max-w-none break-words prose-p:my-1.5 prose-ul:my-1.5 prose-ol:my-1.5 prose-pre:my-2 prose-pre:rounded-md prose-headings:my-2 prose-headings:font-semibold prose-code:text-accent-text prose-code:before:content-none prose-code:after:content-none prose-a:text-accent-text">
                <SafeMarkdown>{completion}</SafeMarkdown>
              </div>
              {!isLoading && !isSummary && completion.trim() && (
                <AnswerRefinementBar
                  density="compact"
                  onRefine={onRefine}
                  onRegenerate={onRegenerate}
                  canRegenerate={canRegenerate}
                  disabled={isLoading}
                />
              )}
            </div>
          </div>
        ) : viewState.kind === "loading" ? (
          <div
            data-clickable
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-2 text-xs text-text-primary ${compactTextSurface} ${overlayTextShadow}`}
          >
            <span className="relative flex h-2 w-2" aria-hidden>
              <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
            </span>
            {viewState.label}
          </div>
        ) : null}
      </div>

      {showLatest && (
        <button
          type="button"
          data-clickable
          onClick={scrollToLatest}
          className="absolute bottom-2 left-1/2 z-10 -translate-x-1/2 animate-fade-in-scale cursor-pointer rounded-full border border-border-subtle bg-surface-raised/95 px-3 py-1 text-[10px] font-medium text-text-secondary shadow-sm backdrop-blur-md transition-colors hover:border-accent/50 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Latest ↓
        </button>
      )}

      {isElectron && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-2 right-3 rounded border border-border-subtle/50 bg-surface-base/75 px-1.5 py-0.5 font-mono text-[9px] text-text-tertiary backdrop-blur-sm"
        >
          {moveShortcutHint}
        </div>
      )}
    </div>
  );
});
