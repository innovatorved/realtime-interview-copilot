"use client";

import { StatusIndicator } from "@/components/ui/status-indicator";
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
  const effectiveStatus: AutoAnswerStatus = enabled ? status : "off";
  const isThinking = effectiveStatus === "thinking";
  const isSpeaking = effectiveStatus === "speaking";
  const stateLabel =
    effectiveStatus !== "off" ? STATUS_LABEL[effectiveStatus] : "Off";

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
      <StatusIndicator
        variant={effectiveStatus}
        size="sm"
        pulse={isThinking || isSpeaking ? "subtle" : "none"}
        decorative
      />
      <span>Auto-Answer</span>
      <span
        className={cn(
          "font-mono uppercase tracking-[0.04em]",
          compact
            ? "sr-only text-[9px] md:not-sr-only md:inline"
            : "text-[10px]",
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
