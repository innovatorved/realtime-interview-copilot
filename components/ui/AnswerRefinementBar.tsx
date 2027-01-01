"use client";

import { RotateCcw } from "lucide-react";
import { memo } from "react";
import { overlayTextShadow } from "@/components/compact/compactTextStyles";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import {
  REFINEMENT_PRESETS,
  type RefinementPreset,
} from "@/lib/refinement-presets";
import { cn } from "@/lib/utils";

interface AnswerRefinementBarProps {
  onRefine?: (preset: RefinementPreset) => void;
  onRegenerate?: () => void;
  canRegenerate?: boolean;
  disabled?: boolean;
  density?: "default" | "compact";
  className?: string;
}

export const AnswerRefinementBar = memo(function AnswerRefinementBar({
  onRefine,
  onRegenerate,
  canRegenerate = false,
  disabled = false,
  density = "default",
  className,
}: AnswerRefinementBarProps) {
  const announce = useLiveAnnouncement();
  const showRegenerate = Boolean(onRegenerate && canRegenerate);
  if (!onRefine && !showRegenerate) return null;

  const isCompact = density === "compact";

  return (
    <div
      data-clickable
      role="toolbar"
      aria-label="Answer follow-up actions"
      className={cn(
        "flex shrink-0 items-center justify-between gap-2",
        isCompact
          ? "mt-2 border-t border-border-subtle/50 pt-1.5"
          : "border-t border-border-default px-3 py-2 sm:px-4",
        className,
      )}
    >
      {onRefine ? (
        <div className="custom-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
          {REFINEMENT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-clickable
              disabled={disabled}
              aria-label={`Refine answer: ${preset.label}`}
              onClick={() => {
                announce(`Refining answer: ${preset.label}`);
                onRefine(preset);
              }}
              className={cn(
                "shrink-0 whitespace-nowrap rounded-full border border-border-default bg-surface-overlay/70 text-text-secondary transition-colors duration-150 hover:border-border-strong hover:bg-surface-raised hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
                isCompact
                  ? "px-2 py-0.5 text-[10px] font-medium"
                  : "px-2.5 py-1 text-[11px] font-medium",
                overlayTextShadow,
              )}
            >
              {preset.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="flex-1" />
      )}

      {showRegenerate && onRegenerate && (
        <button
          type="button"
          data-clickable
          disabled={disabled}
          aria-label="Regenerate answer"
          title="Regenerate answer"
          onClick={() => {
            announce("Regenerating answer");
            onRegenerate();
          }}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-md text-text-secondary transition-colors duration-150 hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
            isCompact
              ? "px-1.5 py-0.5 text-[10px] font-medium"
              : "px-2 py-1 text-[11px] font-medium",
            overlayTextShadow,
          )}
        >
          <RotateCcw
            className={cn("shrink-0", isCompact ? "h-3 w-3" : "h-3.5 w-3.5")}
            aria-hidden="true"
          />
          <span>Regenerate</span>
        </button>
      )}
    </div>
  );
});
