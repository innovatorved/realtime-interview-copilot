"use client";

import { ChevronDown, Settings2 } from "lucide-react";
import { memo, useId, useMemo } from "react";
import type { SavedLlmProviderStatus } from "@/lib/byok-local";
import {
  ANSWER_LANGUAGE_OPTIONS,
  ANSWER_LENGTH_OPTIONS,
  type AnswerLength,
  CODING_LANGUAGE_OPTIONS,
  RESPONSE_TONE_OPTIONS,
  type ResponsePreferences,
} from "@/lib/prompt-storage";
import { cn } from "@/lib/utils";

function formatLengthBadge(answerLength: AnswerLength): string | null {
  if (answerLength === "concise") return "Concise";
  if (answerLength === "detailed") return "Detailed";
  return null;
}

export interface ModelStyleTriggerProps {
  activeModelLabel: string;
  answerLength: AnswerLength;
  open: boolean;
  onToggle: () => void;
  variant?: "compact" | "default";
  controlsId?: string;
}

export const ModelStyleTrigger = memo(function ModelStyleTrigger({
  activeModelLabel,
  answerLength,
  open,
  onToggle,
  variant = "compact",
  controlsId,
}: ModelStyleTriggerProps) {
  const lengthBadge = formatLengthBadge(answerLength);
  const labelText = lengthBadge
    ? `${activeModelLabel} · ${lengthBadge}`
    : activeModelLabel;
  const isHighlighted = open || lengthBadge !== null;

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={controlsId}
      aria-label={`Model and response style: ${labelText}`}
      title={
        open
          ? "Hide model & response style tray"
          : `Model & response style (${labelText})`
      }
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md border font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        variant === "compact" ? "h-7 px-2 text-[11px]" : "h-8 px-2.5 text-xs",
        isHighlighted
          ? "border-accent/40 bg-accent-muted text-accent-text hover:bg-accent/20"
          : "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
      )}
    >
      <span className="max-w-[140px] truncate">{activeModelLabel}</span>
      {lengthBadge && (
        <>
          <span aria-hidden="true" className="opacity-70">
            ·
          </span>
          <span>{lengthBadge}</span>
        </>
      )}
      <ChevronDown
        className={cn(
          "h-3 w-3 shrink-0 transition-transform duration-150",
          open && "rotate-180",
        )}
        aria-hidden="true"
      />
    </button>
  );
});

export interface ModelStyleTrayProps {
  id?: string;
  variant?: "compact" | "default";
  savedProviders: SavedLlmProviderStatus[];
  activeProviderId: string | null;
  switchingProviderId: string | null;
  providerError: string | null;
  preferences: ResponsePreferences;
  onSelectProvider: (providerId: string) => void;
  onUpdatePreferences: (patch: Partial<ResponsePreferences>) => void;
  onOpenSettings?: () => void;
}

export const ModelStyleTray = memo(function ModelStyleTray({
  id,
  variant = "compact",
  savedProviders,
  activeProviderId,
  switchingProviderId,
  providerError,
  preferences,
  onSelectProvider,
  onUpdatePreferences,
  onOpenSettings,
}: ModelStyleTrayProps) {
  const codingSelectId = useId();
  const answerSelectId = useId();

  const duplicateModelNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const provider of savedProviders) {
      const key = provider.modelName.trim().toLowerCase();
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dupes = new Set<string>();
    for (const [key, count] of counts) {
      if (count > 1) dupes.add(key);
    }
    return dupes;
  }, [savedProviders]);

  const showEmptyProviderPrompt = savedProviders.length < 2;

  return (
    <section
      id={id}
      data-clickable
      aria-label="Model and response style"
      className={cn(
        "shrink-0 flex flex-col gap-2.5",
        variant === "compact"
          ? "app-toolbar max-h-[144px] overflow-y-auto border-t border-border-subtle px-3 py-2 custom-scrollbar"
          : "border-t border-border-default bg-surface-raised/60 px-3 py-2.5",
      )}
    >
      {/* Row 1: Active AI Model / Provider pills */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="shrink-0 text-[11px] font-medium text-text-secondary">
            Model
          </span>

          {savedProviders.length > 0 && (
            <div
              role="group"
              aria-label="AI Provider"
              className="flex flex-wrap items-center gap-1.5"
            >
              {savedProviders.map((provider) => {
                const isActive = provider.id === activeProviderId;
                const isSwitching = switchingProviderId === provider.id;
                const modelKey = provider.modelName.trim().toLowerCase();
                const hasDuplicateModel = duplicateModelNames.has(modelKey);
                const pillLabel =
                  hasDuplicateModel && provider.name.trim()
                    ? `${provider.name.trim()} · ${provider.modelName.trim()}`
                    : provider.modelName.trim() ||
                      provider.name.trim() ||
                      "Provider";
                const titleParts = [
                  provider.name.trim(),
                  provider.modelName.trim(),
                  provider.host,
                ].filter(Boolean);

                return (
                  <button
                    key={provider.id}
                    type="button"
                    aria-pressed={isActive}
                    disabled={switchingProviderId !== null}
                    onClick={() => onSelectProvider(provider.id)}
                    title={titleParts.join(" · ")}
                    className={cn(
                      "inline-flex h-6 min-h-6 max-w-[200px] items-center rounded-full border px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait",
                      isActive
                        ? "border-accent/40 bg-accent-muted text-accent-text"
                        : "border-border-subtle bg-surface-overlay/70 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
                      isSwitching && "opacity-70",
                    )}
                  >
                    <span className="truncate">{pillLabel}</span>
                  </button>
                );
              })}
            </div>
          )}

          {showEmptyProviderPrompt && (
            <span className="text-[11px] text-text-tertiary">
              {savedProviders.length === 0
                ? "No AI provider configured."
                : "Add another provider to switch models live."}
            </span>
          )}
        </div>

        {showEmptyProviderPrompt && onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex h-6 min-h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-accent-text cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Settings2 className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Manage in Settings</span>
          </button>
        )}
      </div>

      {providerError && (
        <p role="alert" className="text-[11px] text-destructive">
          {providerError}
        </p>
      )}

      <div className="h-px w-full bg-border-subtle" aria-hidden="true" />

      {/* Row 2: Answer Length, Tone, Coding Language, Answer Language */}
      <div className="grid grid-cols-2 items-end gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_minmax(0,0.85fr)_minmax(0,0.85fr)]">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[11px] font-medium text-text-secondary">
            Answer Length
          </span>
          <div
            role="group"
            aria-label="Answer Length"
            className="inline-flex items-center rounded-md border border-border-subtle bg-surface-inset p-0.5"
          >
            {ANSWER_LENGTH_OPTIONS.map((option) => {
              const selected = preferences.answerLength === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={selected}
                  title={option.hint}
                  onClick={() =>
                    onUpdatePreferences({ answerLength: option.value })
                  }
                  className={cn(
                    "flex-1 h-6 min-h-6 rounded px-1.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border border-accent/40 bg-accent-muted text-accent-text"
                      : "border border-transparent text-text-secondary hover:text-text-primary",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[11px] font-medium text-text-secondary">
            Tone
          </span>
          <div
            role="group"
            aria-label="Tone"
            className="inline-flex items-center rounded-md border border-border-subtle bg-surface-inset p-0.5"
          >
            {RESPONSE_TONE_OPTIONS.map((option) => {
              const selected = preferences.tone === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onUpdatePreferences({ tone: option.value })}
                  className={cn(
                    "flex-auto h-6 min-h-6 rounded px-2 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border border-accent/40 bg-accent-muted text-accent-text"
                      : "border border-transparent text-text-secondary hover:text-text-primary",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <label
            htmlFor={codingSelectId}
            className="text-[11px] font-medium text-text-secondary"
          >
            Coding Language
          </label>
          <div className="relative">
            <select
              id={codingSelectId}
              aria-label="Coding Language"
              value={preferences.codingLanguage}
              onChange={(e) =>
                onUpdatePreferences({ codingLanguage: e.target.value })
              }
              className="h-7 w-full cursor-pointer appearance-none rounded-md border border-border-subtle bg-surface-inset pl-2.5 pr-7 text-[11px] font-medium text-text-primary transition-colors hover:border-border-default focus-visible:border-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {CODING_LANGUAGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.value === "auto" ? "Auto" : option.label}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-secondary"
              aria-hidden="true"
            />
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <label
            htmlFor={answerSelectId}
            className="text-[11px] font-medium text-text-secondary"
          >
            Answer Language
          </label>
          <div className="relative">
            <select
              id={answerSelectId}
              aria-label="Answer Language"
              value={preferences.answerLanguage}
              onChange={(e) =>
                onUpdatePreferences({ answerLanguage: e.target.value })
              }
              className="h-7 w-full cursor-pointer appearance-none rounded-md border border-border-subtle bg-surface-inset pl-2.5 pr-7 text-[11px] font-medium text-text-primary transition-colors hover:border-border-default focus-visible:border-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {ANSWER_LANGUAGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.value === "auto" ? "Auto" : option.label}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-secondary"
              aria-hidden="true"
            />
          </div>
        </div>
      </div>
    </section>
  );
});
