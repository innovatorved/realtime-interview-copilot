"use client";

import { X } from "lucide-react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { MAX_STT_VOCABULARY_TERMS } from "@/lib/transcription/sttVocabulary";

export interface CustomVocabularyPanelProps {
  idPrefix: string;
  autoExtractVocabulary: boolean;
  onAutoExtractChange: (enabled: boolean) => void;
  autoExtractedTerms: string[];
  profileLabel?: string | null;
  manualTerms: string[];
  pendingInput: string;
  onPendingInputChange: (value: string) => void;
  onCommitTerms: (raw: string) => void;
  onRemoveTerm: (term: string) => void;
  totalTermCount: number;
}

export function CustomVocabularyPanel({
  idPrefix,
  autoExtractVocabulary,
  onAutoExtractChange,
  autoExtractedTerms,
  profileLabel,
  manualTerms,
  pendingInput,
  onPendingInputChange,
  onCommitTerms,
  onRemoveTerm,
  totalTermCount,
}: CustomVocabularyPanelProps) {
  const autoBoostId = `${idPrefix}-auto-boost-vocab`;
  const manualInputId = `${idPrefix}-manual-vocab-input`;
  const atManualLimit = manualTerms.length >= MAX_STT_VOCABULARY_TERMS;
  const headingSuffix = profileLabel?.trim()
    ? profileLabel.trim()
    : "Active interview profile";

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      if (pendingInput.trim()) {
        e.preventDefault();
        onCommitTerms(pendingInput);
      } else if (e.key === "Enter") {
        // Prevent accidental parent form submission while typing in the chip box.
        e.preventDefault();
      }
      return;
    }

    if (e.key === "Backspace" && !pendingInput && manualTerms.length > 0) {
      e.preventDefault();
      onRemoveTerm(manualTerms[manualTerms.length - 1]);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text");
    if (pasted && /[,\n\r]/.test(pasted)) {
      e.preventDefault();
      onCommitTerms(pasted);
    }
  };

  return (
    <div
      className="space-y-4 border-t border-border-subtle pt-5"
      aria-label="Custom Vocabulary"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[14px] font-semibold text-text-primary">
            Custom Vocabulary
          </h3>
          <p className="mt-0.5 text-xs text-text-secondary">
            Boost company names, acronyms, and domain terms for both Deepgram
            and OpenAI.
          </p>
        </div>
        <span
          className="shrink-0 rounded-full border border-border-default bg-surface-elevated px-2.5 py-0.5 font-mono text-[11px] text-text-secondary"
          data-testid="stt-vocab-counter"
        >
          {totalTermCount} / {MAX_STT_VOCABULARY_TERMS} terms
        </span>
      </div>

      <div className="overflow-hidden rounded-lg border border-border-default bg-surface-elevated">
        <label
          htmlFor={autoBoostId}
          className="flex cursor-pointer items-start gap-2.5 p-3.5 transition-colors hover:bg-surface-hover/40"
        >
          <input
            id={autoBoostId}
            name="autoExtractVocabulary"
            type="checkbox"
            checked={autoExtractVocabulary}
            onChange={(e) => onAutoExtractChange(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 cursor-pointer rounded border-border-strong accent-accent"
          />
          <span className="space-y-0.5">
            <span className="block text-[13px] font-medium text-text-primary">
              Auto-boost terms from active interview profile
            </span>
            <span className="block text-xs text-text-secondary">
              Reads company, resume, job description, and notes automatically.
            </span>
          </span>
        </label>

        {autoExtractVocabulary && (
          <div className="px-3.5 pb-3.5">
            <div className="space-y-2 rounded-lg border border-border-subtle bg-surface-inset p-3">
              <div className="font-mono text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                Auto-extracted · {headingSuffix}
              </div>
              {autoExtractedTerms.length > 0 ? (
                <div
                  className="flex flex-wrap gap-1.5"
                  data-testid="stt-auto-extracted-chips"
                >
                  {autoExtractedTerms.map((term) => (
                    <span
                      key={term}
                      className="inline-flex items-center rounded-full border border-border-default bg-surface-elevated px-2.5 py-0.5 font-mono text-[11px] text-accent-text"
                    >
                      {term}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-text-tertiary">
                  No terms detected yet. Add a company, resume, job description,
                  or notes in Interview Context to auto-extract keyterms.
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={manualInputId}
          className="block text-xs font-medium text-text-primary"
        >
          Manual terms (optional)
        </label>
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border-default bg-surface-inset px-2.5 py-2 transition-colors focus-within:border-border-strong focus-within:ring-2 focus-within:ring-ring">
          {manualTerms.map((term) => (
            <span
              key={term}
              className="inline-flex items-center gap-1 rounded-full border border-border-default bg-surface-elevated px-2.5 py-0.5 font-mono text-[11px] text-text-primary"
            >
              <span>{term}</span>
              <button
                type="button"
                aria-label={`Remove ${term}`}
                onClick={() => onRemoveTerm(term)}
                className="cursor-pointer text-text-tertiary transition-colors hover:text-text-primary"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          <input
            id={manualInputId}
            type="text"
            value={pendingInput}
            disabled={atManualLimit}
            onChange={(e) => onPendingInputChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onBlur={() => {
              if (pendingInput.trim()) {
                onCommitTerms(pendingInput);
              }
            }}
            placeholder={
              atManualLimit
                ? `Maximum ${MAX_STT_VOCABULARY_TERMS} manual terms reached`
                : "Add a term and press Enter..."
            }
            className="min-w-[180px] flex-1 border-0 bg-transparent p-0.5 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-0 disabled:cursor-not-allowed disabled:opacity-60"
            autoComplete="off"
          />
        </div>
      </div>
    </div>
  );
}
