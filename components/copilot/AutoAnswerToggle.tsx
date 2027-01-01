"use client";

import { cn } from "@/lib/utils";

type AutoAnswerStatus = "off" | "listening" | "speaking" | "thinking";

interface AutoAnswerToggleProps {
  enabled: boolean;
  status: AutoAnswerStatus;
  onToggle: () => void;
  compact?: boolean;
}

const STATUS_LABEL: Record<Exclude<AutoAnswerStatus, "off">, string> = {
  listening: "On",
  speaking: "Hearing",
  thinking: "Answering",
};

/** Clean ON/OFF toggle for hands-free Auto-Answer (shared by Full & Compact). */
export function AutoAnswerToggle({
  enabled,
  status,
  onToggle,
  compact = false,
}: AutoAnswerToggleProps) {
  const isThinking = enabled && status === "thinking";
  const isSpeaking = enabled && status === "speaking";
  const stateLabel = enabled && status !== "off" ? STATUS_LABEL[status] : "Off";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={onToggle}
      title={
        enabled
          ? "Auto-Answer is ON — automatically answers each question when the speaker pauses. Click to turn off."
          : "Auto-Answer: automatically answers each question when the speaker pauses — no need to press Enter."
      }
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md border font-medium transition-colors cursor-pointer whitespace-nowrap",
        compact ? "h-7 px-2 text-[11px]" : "h-8 px-2.5 text-xs",
        enabled
          ? isThinking
            ? "border-info/30 bg-info/15 text-info hover:bg-info/20"
            : "border-accent/30 bg-accent-muted text-accent-text hover:bg-accent/20"
          : "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full transition-colors",
          !enabled
            ? "bg-text-tertiary/60"
            : isThinking
              ? "animate-pulse bg-info motion-reduce:animate-none motion-reduce:ring-2 motion-reduce:ring-info/40"
              : isSpeaking
                ? "animate-pulse bg-accent motion-reduce:animate-none motion-reduce:ring-2 motion-reduce:ring-accent/40"
                : "bg-accent",
        )}
      />
      <span>Auto-Answer</span>
      <span
        className={cn(
          "font-mono uppercase tracking-[0.04em]",
          compact ? "hidden text-[9px] md:inline" : "text-[10px]",
          !enabled
            ? "text-text-tertiary"
            : isThinking
              ? "text-info/85"
              : "text-accent-text/80",
        )}
      >
        {stateLabel}
      </span>
    </button>
  );
}
