"use client";

import { memo } from "react";
import { overlayTextShadow } from "@/components/compact/compactTextStyles";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { cn } from "@/lib/utils";
import {
  SCREENSHOT_INTENT_PRESETS,
  type ScreenshotIntentId,
} from "@/lib/vision-screenshot";

interface ScreenshotIntentChipsProps {
  selectedIntent: ScreenshotIntentId;
  onSelectIntent: (intent: ScreenshotIntentId) => void;
  disabled?: boolean;
  density?: "default" | "compact";
  className?: string;
}

export const ScreenshotIntentChips = memo(function ScreenshotIntentChips({
  selectedIntent,
  onSelectIntent,
  disabled = false,
  density = "default",
  className,
}: ScreenshotIntentChipsProps) {
  const announce = useLiveAnnouncement();
  const isCompact = density === "compact";

  return (
    <div
      data-clickable
      role="group"
      aria-label="Screenshot analysis intent"
      className={cn("flex shrink-0 items-center gap-1", className)}
    >
      {SCREENSHOT_INTENT_PRESETS.map((preset) => {
        const isSelected = preset.id === selectedIntent;
        return (
          <button
            key={preset.id}
            type="button"
            data-clickable
            disabled={disabled}
            aria-pressed={isSelected}
            aria-label={`Screenshot intent: ${preset.label}`}
            onClick={() => {
              onSelectIntent(preset.id);
              announce(`Screenshot intent set to ${preset.label}`);
            }}
            className={cn(
              "shrink-0 whitespace-nowrap rounded border font-mono font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
              isCompact ? "px-2 py-0.5 text-[10px]" : "px-2.5 py-1 text-[11px]",
              isSelected
                ? "border-accent/40 bg-accent-muted text-accent-text"
                : "border-border-subtle bg-surface-elevated/70 text-text-secondary hover:border-border-strong hover:text-text-primary",
              overlayTextShadow,
            )}
          >
            {preset.label}
          </button>
        );
      })}
    </div>
  );
});
