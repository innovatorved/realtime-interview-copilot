"use client";

import {
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CornerDownRight,
  Download,
} from "lucide-react";
import { memo, useCallback, useState } from "react";
import {
  compactTextSurface,
  overlayPanel,
  overlayTextShadow,
} from "@/components/compact/compactTextStyles";
import SafeMarkdown from "@/components/SafeMarkdown";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/Kbd";

interface OutputCardProps {
  completion: string;
  onSave: () => void;
  focusedQuestion?: string;
  turnsCount?: number;
  activeTurnIndex?: number;
  canGoPrevTurn?: boolean;
  canGoNextTurn?: boolean;
  onPrevTurn?: () => void;
  onNextTurn?: () => void;
}

export const OutputCard = memo(function OutputCard({
  completion,
  onSave,
  focusedQuestion,
  turnsCount = 0,
  activeTurnIndex = 0,
  canGoPrevTurn = false,
  canGoNextTurn = false,
  onPrevTurn,
  onNextTurn,
}: OutputCardProps) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleSaveClick = useCallback(() => {
    if (!completion.trim()) return;
    onSave();
    setSaved(true);
    setTimeout(() => setSaved(false), 1800);
  }, [completion, onSave]);

  const handleCopy = useCallback(async () => {
    if (!completion.trim() || typeof navigator === "undefined") return;
    try {
      await navigator.clipboard.writeText(completion);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore clipboard failures */
    }
  }, [completion]);

  const handleDownload = useCallback(() => {
    if (!completion.trim() || typeof document === "undefined") return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const blob = new Blob([completion], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `copilot-output-${stamp}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [completion]);

  const displayTurnNum =
    turnsCount > 0 ? Math.min(Math.max(activeTurnIndex + 1, 1), turnsCount) : 0;

  return (
    <div
      className={`flex h-full min-h-0 flex-1 flex-col overflow-hidden ${overlayPanel}`}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-default px-4 py-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`shrink-0 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-text-tertiary ${overlayTextShadow}`}
          >
            Output
          </span>

          {turnsCount > 0 && onPrevTurn && onNextTurn && (
            <fieldset
              className="m-0 inline-flex items-center rounded-md border border-border-default bg-surface-inset px-1 py-0.5"
              aria-label="Turn history navigation"
            >
              <button
                type="button"
                onClick={onPrevTurn}
                disabled={!canGoPrevTurn}
                title="Previous answer"
                aria-label="Previous answer"
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary disabled:pointer-events-none disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft className="h-3 w-3" />
                <span className="hidden sm:inline">Prev</span>
              </button>
              <span className="px-1.5 font-mono text-[10px] tabular-nums text-text-tertiary">
                {displayTurnNum} / {turnsCount}
              </span>
              <button
                type="button"
                onClick={onNextTurn}
                disabled={!canGoNextTurn}
                title="Next answer"
                aria-label="Next answer"
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary disabled:pointer-events-none disabled:opacity-35 cursor-pointer"
              >
                <span className="hidden sm:inline">Next</span>
                <ChevronRight className="h-3 w-3" />
              </button>
            </fieldset>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {completion.trim() && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 shrink-0 gap-1 px-2 text-[11px] text-text-secondary hover:text-text-primary"
                onClick={() => void handleCopy()}
                title="Copy output as Markdown"
                aria-label="Copy output as Markdown"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="hidden sm:inline">
                  {copied ? "Copied" : "Copy"}
                </span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 shrink-0 gap-1 px-2 text-[11px] text-text-secondary hover:text-text-primary"
                onClick={handleDownload}
                title="Download output as Markdown (.md)"
                aria-label="Download output as Markdown"
              >
                <Download className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden sm:inline">.md</span>
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!completion.trim()}
            className="h-8 shrink-0 gap-1.5 text-[11px]"
            onClick={handleSaveClick}
          >
            {saved ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <BookmarkPlus className="h-3.5 w-3.5 shrink-0" />
            )}
            {saved ? "Saved" : "Save note"}
          </Button>
        </div>
      </div>

      {focusedQuestion?.trim() && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-surface-inset/50 px-4 py-1.5 text-[11px] text-text-secondary">
          <CornerDownRight
            className="h-3 w-3 shrink-0 text-accent-text"
            aria-hidden
          />
          <span className="min-w-0 truncate" title={focusedQuestion}>
            {focusedQuestion}
          </span>
        </div>
      )}

      <div className="custom-scrollbar scroll-fade-y min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5 sm:py-5">
        {!completion ? (
          <div
            className={`flex h-full min-h-[80px] flex-col items-start justify-center px-1 ${overlayTextShadow}`}
          >
            <p className="text-sm font-medium text-text-secondary">
              Ready when you are
            </p>
            <p className="mt-1 inline-flex flex-wrap items-center gap-1.5 text-xs text-text-tertiary">
              Start recording or press
              <Kbd keys="↵" size="sm" />
              to generate
            </p>
          </div>
        ) : (
          <div
            className={`prose prose-invert prose-sm max-w-none text-sm leading-relaxed text-text-primary ${compactTextSurface} ${overlayTextShadow}`}
          >
            <SafeMarkdown>{completion}</SafeMarkdown>
          </div>
        )}
      </div>
    </div>
  );
});
