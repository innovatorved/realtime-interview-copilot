"use client";

import { ChevronDown, Headphones, Volume2 } from "lucide-react";
import { memo, useEffect, useId, useRef, useState } from "react";
import { useCopilotReadAloud } from "@/components/CopilotSessionProvider";
import { formatShortcut, Kbd } from "@/components/ui/Kbd";
import { READ_ALOUD_RATES } from "@/lib/read-aloud";
import { cn } from "@/lib/utils";

const EARPHONE_WARNING_TEXT =
  "Use earphones so interviewers cannot hear playback.";

function formatRateLabel(rate: number): string {
  return Number.isInteger(rate) ? `${rate.toFixed(1)}x` : `${rate}x`;
}

interface ReadAloudListenButtonProps {
  text: string;
  compact?: boolean;
  className?: string;
}

export const ReadAloudListenButton = memo(function ReadAloudListenButton({
  text,
  compact = false,
  className,
}: ReadAloudListenButtonProps) {
  const { isSupported, isSpeaking, speak, stop } = useCopilotReadAloud();

  if (!isSupported) return null;

  const hasText = text.trim().length > 0;
  if (!hasText && !isSpeaking) return null;

  const shortcut = formatShortcut(["Mod", "Shift", "K"]);
  const title = isSpeaking
    ? `Stop reading aloud (${shortcut})`
    : `Read answer aloud (${shortcut}) — ${EARPHONE_WARNING_TEXT}`;

  return (
    <button
      type="button"
      data-clickable
      onClick={() => {
        if (isSpeaking) {
          stop();
        } else if (hasText) {
          speak(text);
        }
      }}
      title={title}
      aria-label={isSpeaking ? "Stop reading aloud" : "Listen to answer"}
      aria-pressed={isSpeaking}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        compact
          ? "h-6 gap-1 px-1.5 text-[10px]"
          : "h-7 gap-1.5 px-2.5 text-[11px]",
        isSpeaking
          ? "bg-accent text-accent-foreground hover:bg-accent-hover"
          : "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
        className,
      )}
    >
      <Volume2
        className={cn(
          "shrink-0",
          compact ? "h-3 w-3" : "h-3.5 w-3.5",
          isSpeaking && "animate-pulse",
        )}
        aria-hidden
      />
      <span>{isSpeaking ? "Stop" : "Listen"}</span>
    </button>
  );
});

interface ReadAloudSettingsPopoverProps {
  compact?: boolean;
  align?: "left" | "right";
  className?: string;
}

export const ReadAloudSettingsPopover = memo(function ReadAloudSettingsPopover({
  compact = false,
  align = "right",
  className,
}: ReadAloudSettingsPopoverProps) {
  const {
    isSupported,
    isSpeaking,
    voices,
    autoReadAloud,
    setAutoReadAloud,
    rate,
    setRate,
    voiceURI,
    setVoiceURI,
  } = useCopilotReadAloud();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const voiceSelectId = useId();

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  if (!isSupported) return null;

  const shortcut = formatShortcut(["Mod", "Shift", "K"]);
  const triggerTitle = autoReadAloud
    ? `Read Aloud (Auto-read ON · ${shortcut}) — ${EARPHONE_WARNING_TEXT}`
    : `Read Aloud settings (${shortcut}) — ${EARPHONE_WARNING_TEXT}`;

  return (
    <div
      ref={containerRef}
      data-clickable
      className={cn("relative inline-flex shrink-0", className)}
    >
      <button
        type="button"
        data-clickable
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-haspopup="dialog"
        aria-label="Read Aloud settings"
        title={triggerTitle}
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center rounded-md border font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          compact ? "h-7 gap-1 px-2 text-[11px]" : "h-7 gap-1 px-2 text-[11px]",
          autoReadAloud || isSpeaking || open
            ? "border-accent/30 bg-accent-muted text-accent-text hover:bg-accent/20"
            : "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
        )}
      >
        {compact ? (
          <Volume2
            className={cn(
              "h-3.5 w-3.5 shrink-0",
              isSpeaking && "animate-pulse",
            )}
            aria-hidden
          />
        ) : null}
        <span className={compact ? "hidden md:inline" : undefined}>
          Read Aloud
        </span>
        {autoReadAloud && (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
            aria-hidden
          />
        )}
        <ChevronDown
          className={cn(
            "h-3 w-3 shrink-0 text-text-tertiary transition-transform",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Read Aloud settings"
          data-clickable
          className={cn(
            "absolute top-full z-50 mt-1.5 w-72 rounded-xl border border-border-default bg-surface-raised/95 p-3 shadow-xl backdrop-blur-md",
            align === "left" ? "left-0" : "right-0",
          )}
        >
          {/* Auto-read toggle */}
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-2.5">
            <span className="text-xs font-medium text-text-primary">
              Auto-read new answers
            </span>
            <button
              type="button"
              role="switch"
              data-clickable
              aria-checked={autoReadAloud}
              aria-label="Auto-read new answers"
              onClick={() => setAutoReadAloud(!autoReadAloud)}
              className={cn(
                "relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                autoReadAloud
                  ? "border-accent/40 bg-accent"
                  : "border-border-default bg-surface-overlay",
              )}
            >
              <span
                className={cn(
                  "pointer-events-none inline-block h-3 w-3 rounded-full transition-transform",
                  autoReadAloud
                    ? "translate-x-3.5 bg-accent-foreground"
                    : "translate-x-0.5 bg-text-secondary",
                )}
              />
            </button>
          </div>

          {/* Speed selector */}
          <div className="border-b border-border-subtle py-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.04em] text-text-tertiary">
                Speed
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {READ_ALOUD_RATES.map((preset) => {
                const active = Math.abs(rate - preset) < 0.01;
                return (
                  <button
                    key={preset}
                    type="button"
                    data-clickable
                    aria-pressed={active}
                    onClick={() => setRate(preset)}
                    className={cn(
                      "cursor-pointer rounded-md border py-1 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "border-accent bg-accent font-semibold text-accent-foreground"
                        : "border-border-subtle bg-surface-inset text-text-secondary hover:border-border-default hover:text-text-primary",
                    )}
                  >
                    {formatRateLabel(preset)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Voice selector */}
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle py-2.5">
            <label
              htmlFor={voiceSelectId}
              className="font-mono text-[10px] font-medium uppercase tracking-[0.04em] text-text-tertiary"
            >
              Voice
            </label>
            <div className="relative flex-1 max-w-[170px]">
              <select
                id={voiceSelectId}
                data-clickable
                aria-label="Voice"
                value={voiceURI}
                onChange={(e) => setVoiceURI(e.target.value)}
                disabled={voices.length === 0}
                className="w-full appearance-none rounded-md border border-border-default bg-surface-inset px-2 py-1 pr-6 text-xs text-text-primary focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              >
                <option value="">System Default</option>
                {voices.map((voice) => (
                  <option key={voice.voiceURI} value={voice.voiceURI}>
                    {voice.name}
                    {voice.lang ? ` (${voice.lang})` : ""}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary"
                aria-hidden
              />
            </div>
          </div>

          {/* Global shortcut hint */}
          <div className="flex items-center justify-between pt-2.5 pb-1.5">
            <span className="font-mono text-[10px] text-text-tertiary">
              Toggle or mute with
            </span>
            <Kbd keys={["Mod", "Shift", "K"]} size="xs" />
          </div>

          {/* Earphone reminder banner */}
          <div className="mt-1 flex items-start gap-1.5 rounded-lg border border-warning/25 bg-warning/10 p-2">
            <Headphones
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning"
              aria-hidden
            />
            <p className="text-[11px] leading-snug text-warning">
              {EARPHONE_WARNING_TEXT}
            </p>
          </div>
        </div>
      )}
    </div>
  );
});
