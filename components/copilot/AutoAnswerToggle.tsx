"use client";

import { Check, ChevronDown } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { usePauseTimingPreset } from "@/components/TranscriptionContext";
import { useDismissOnEscape } from "@/hooks/useDismissOnEscape";
import {
  getPauseTimingPreset,
  PAUSE_TIMING_PRESETS,
  type PauseTimingPresetId,
} from "@/lib/transcription/pauseTimingPresets";
import { cn } from "@/lib/utils";

type AutoAnswerStatus = "off" | "listening" | "speaking" | "thinking";

interface AutoAnswerToggleProps {
  enabled: boolean;
  status: AutoAnswerStatus;
  onToggle: () => void;
  compact?: boolean;
  pauseTimingPreset?: PauseTimingPresetId;
  onSelectPauseTimingPreset?: (preset: PauseTimingPresetId) => void;
}

const STATUS_LABEL: Record<Exclude<AutoAnswerStatus, "off">, string> = {
  listening: "On",
  speaking: "Hearing",
  thinking: "Answering",
};

const POPOVER_WIDTH_PX = 288;
const VIEWPORT_PADDING_PX = 8;

/**
 * Split control for hands-free Auto-Answer (shared by Full & Compact toolbars).
 * Left segment preserves one-click ON/OFF switching (`role="switch"`).
 * Right segment opens the Pause timing preset popover (`Fast`, `Medium`, `Quality`).
 */
export function AutoAnswerToggle({
  enabled,
  status,
  onToggle,
  compact = false,
  pauseTimingPreset: controlledPreset,
  onSelectPauseTimingPreset,
}: AutoAnswerToggleProps) {
  const ctx = usePauseTimingPreset();
  const activePresetId = controlledPreset ?? ctx.pauseTimingPreset;
  const selectPreset = onSelectPauseTimingPreset ?? ctx.setPauseTimingPreset;
  const activePreset = getPauseTimingPreset(activePresetId);

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{
    top: number;
    left: number;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const listboxId = useId();
  const headingId = useId();

  const isThinking = enabled && status === "thinking";
  const isSpeaking = enabled && status === "speaking";
  const stateLabel = enabled && status !== "off" ? STATUS_LABEL[status] : "Off";

  const updatePopoverPosition = useCallback(() => {
    const anchor = containerRef.current ?? triggerRef.current;
    if (!anchor || typeof window === "undefined") return;
    const rect = anchor.getBoundingClientRect();
    const maxLeft = Math.max(
      VIEWPORT_PADDING_PX,
      window.innerWidth - POPOVER_WIDTH_PX - VIEWPORT_PADDING_PX,
    );
    const left = Math.max(VIEWPORT_PADDING_PX, Math.min(rect.left, maxLeft));
    const top = Math.min(
      rect.bottom + 6,
      Math.max(VIEWPORT_PADDING_PX, window.innerHeight - 260),
    );
    setPopoverPos({ top, left });
  }, []);

  const closePopover = useCallback((returnFocus = false) => {
    setPopoverOpen(false);
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  useDismissOnEscape(popoverOpen, () => closePopover(true));

  useEffect(() => {
    if (!popoverOpen || typeof window === "undefined") return;
    updatePopoverPosition();

    const handlePointerDown = (event: MouseEvent | PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        containerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      closePopover(false);
    };

    const handleReposition = () => updatePopoverPosition();

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
    };
  }, [popoverOpen, updatePopoverPosition, closePopover]);

  useEffect(() => {
    if (!popoverOpen) return;
    const activeIdx = PAUSE_TIMING_PRESETS.findIndex(
      (p) => p.id === activePreset.id,
    );
    const focusTarget = optionRefs.current[Math.max(0, activeIdx)];
    focusTarget?.focus();
  }, [popoverOpen, activePreset.id]);

  const handleSelectOption = useCallback(
    (presetId: PauseTimingPresetId) => {
      selectPreset(presetId);
      closePopover(true);
    },
    [selectPreset, closePopover],
  );

  const handleOptionKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const total = PAUSE_TIMING_PRESETS.length;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        optionRefs.current[(index + 1) % total]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        optionRefs.current[(index - 1 + total) % total]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        optionRefs.current[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        optionRefs.current[total - 1]?.focus();
      } else if (event.key === "Tab") {
        closePopover(false);
      }
    },
    [closePopover],
  );

  const toneClasses = enabled
    ? isThinking
      ? "border-info/30 bg-info/15 text-info"
      : "border-accent/30 bg-accent-muted text-accent-text"
    : "border-border-default bg-surface-overlay/60 text-text-secondary";

  const segmentHoverClasses = enabled
    ? isThinking
      ? "hover:bg-info/20"
      : "hover:bg-accent/20"
    : "hover:bg-surface-overlay hover:text-text-primary";

  const dividerClasses = enabled
    ? isThinking
      ? "bg-info/30"
      : "bg-accent/30"
    : "bg-border-default/80";

  const popoverNode =
    popoverOpen && popoverPos && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            id={listboxId}
            role="listbox"
            aria-labelledby={headingId}
            data-clickable
            style={{
              top: `${popoverPos.top}px`,
              left: `${popoverPos.left}px`,
              width: `${POPOVER_WIDTH_PX}px`,
            }}
            className="fixed z-50 rounded-xl border border-border-default bg-surface-elevated p-2 shadow-[0_12px_32px_-4px_rgba(0,0,0,0.55)]"
          >
            <div className="px-2.5 pt-1 pb-2">
              <div
                id={headingId}
                className="text-xs font-medium text-text-secondary"
              >
                Pause timing
              </div>
            </div>

            <div className="space-y-1">
              {PAUSE_TIMING_PRESETS.map((preset, idx) => {
                const isSelected = preset.id === activePreset.id;
                return (
                  <button
                    key={preset.id}
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleSelectOption(preset.id)}
                    onKeyDown={(e) => handleOptionKeyDown(e, idx)}
                    className={cn(
                      "flex w-full items-start justify-between gap-3 rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isSelected
                        ? "border-accent/35 bg-accent-muted"
                        : "border-transparent hover:bg-surface-overlay/80",
                    )}
                  >
                    <div className="min-w-0">
                      <div
                        className={cn(
                          "text-xs font-medium",
                          isSelected ? "text-accent-text" : "text-text-primary",
                        )}
                      >
                        {preset.label}
                      </div>
                      <div className="mt-0.5 text-[11px] text-text-secondary">
                        {preset.pauseHint} · {preset.description}
                      </div>
                    </div>
                    <Check
                      aria-hidden="true"
                      className={cn(
                        "mt-0.5 h-4 w-4 shrink-0 text-accent-text transition-opacity",
                        isSelected ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </button>
                );
              })}
            </div>

            <div className="mt-2 border-t border-border-subtle px-2.5 pt-2 pb-0.5">
              <p className="text-[11px] text-text-tertiary">
                Applies to live mic &amp; transcription stream.
              </p>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div
      ref={containerRef}
      className={cn(
        "inline-flex shrink-0 items-center overflow-hidden rounded-md border font-medium transition-colors whitespace-nowrap",
        compact ? "h-7 text-[11px]" : "h-8 text-xs",
        toneClasses,
      )}
    >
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
          "inline-flex h-full items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          compact ? "px-2" : "px-2.5",
          segmentHoverClasses,
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full transition-colors",
            !enabled
              ? "bg-text-tertiary/60"
              : isThinking
                ? "animate-pulse bg-info"
                : isSpeaking
                  ? "animate-pulse bg-accent"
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

      <span
        aria-hidden="true"
        className={cn("w-px shrink-0", compact ? "h-4" : "h-5", dividerClasses)}
      />

      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={popoverOpen}
        aria-controls={popoverOpen ? listboxId : undefined}
        aria-label={`Pause timing: ${activePreset.label} (${activePreset.pauseHint})`}
        title={`Pause timing: ${activePreset.label} (${activePreset.pauseHint}) — click to adjust`}
        onClick={() => {
          if (popoverOpen) {
            closePopover(false);
          } else {
            updatePopoverPosition();
            setPopoverOpen(true);
          }
        }}
        className={cn(
          "inline-flex h-full items-center gap-1 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          compact ? "px-1.5" : "px-2",
          segmentHoverClasses,
        )}
      >
        {compact ? (
          <span className="font-mono text-[10px] opacity-90">
            {activePreset.compactBadge}
          </span>
        ) : (
          <span>{activePreset.label}</span>
        )}
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "shrink-0 transition-transform",
            compact ? "h-3 w-3" : "h-3.5 w-3.5",
            popoverOpen && "rotate-180",
          )}
        />
      </button>

      {popoverNode}
    </div>
  );
}
