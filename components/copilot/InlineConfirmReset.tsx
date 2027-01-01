"use client";

import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { usePausableTimer } from "@/hooks/usePausableTimer";
import { cn } from "@/lib/utils";

export const INLINE_CONFIRM_AUTO_CANCEL_MS = 5_000;

interface InlineConfirmResetProps {
  onConfirm: () => void;
  disabled?: boolean;
  size?: "compact" | "default";
  title?: string;
  ariaLabel?: string;
}

export function InlineConfirmReset({
  onConfirm,
  disabled = false,
  size = "default",
  title = "Start a new session (clears transcript, outputs, history & Ask AI chat)",
  ariaLabel = "Start a new session",
}: InlineConfirmResetProps) {
  const [confirming, setConfirming] = useState(false);
  const groupRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const shouldRestoreFocusRef = useRef(false);

  const cancel = useCallback((options?: { restoreFocus?: boolean }) => {
    shouldRestoreFocusRef.current = Boolean(options?.restoreFocus);
    setConfirming(false);
  }, []);

  const handleExpire = useCallback(() => {
    cancel({ restoreFocus: true });
  }, [cancel]);

  const { pauseHandlers } = usePausableTimer({
    active: confirming,
    durationMs: INLINE_CONFIRM_AUTO_CANCEL_MS,
    onExpire: handleExpire,
  });

  useEffect(() => {
    if (disabled && confirming) {
      cancel({ restoreFocus: false });
    }
  }, [cancel, disabled, confirming]);

  useEffect(() => {
    if (!confirming && shouldRestoreFocusRef.current) {
      shouldRestoreFocusRef.current = false;
      triggerRef.current?.focus();
    }
  }, [confirming]);

  useEffect(() => {
    if (!confirming) return;

    groupRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel({ restoreFocus: true });
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [cancel, confirming]);

  const isCompact = size === "compact";

  if (confirming) {
    return (
      <div
        ref={groupRef}
        tabIndex={-1}
        role="group"
        aria-label="Confirm session reset"
        onMouseEnter={pauseHandlers.onMouseEnter}
        onMouseLeave={pauseHandlers.onMouseLeave}
        onFocus={pauseHandlers.onFocus}
        onBlur={(e) => {
          pauseHandlers.onBlur(e);
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            cancel({ restoreFocus: false });
          }
        }}
        className="inline-flex shrink-0 items-center gap-1 outline-none"
      >
        <Button
          type="button"
          variant="destructive"
          size="sm"
          onClick={() => {
            shouldRestoreFocusRef.current = false;
            setConfirming(false);
            onConfirm();
          }}
          className={cn(
            "shrink-0 whitespace-nowrap cursor-pointer",
            isCompact ? "h-7 px-2 text-[11px]" : "h-8 px-2.5 text-xs",
          )}
        >
          Confirm reset
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => cancel({ restoreFocus: true })}
          className={cn(
            "shrink-0 whitespace-nowrap text-text-secondary hover:text-text-primary cursor-pointer",
            isCompact ? "h-7 px-1.5 text-[11px]" : "h-8 px-2 text-xs",
          )}
        >
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <Button
      ref={triggerRef}
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => setConfirming(true)}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      className={cn(
        "shrink-0 whitespace-nowrap cursor-pointer",
        isCompact
          ? "h-7 gap-1 rounded-md px-1.5 text-text-tertiary hover:bg-destructive-muted hover:text-destructive"
          : "h-8 gap-1.5 px-2.5 text-xs text-text-secondary hover:bg-destructive-muted hover:text-destructive disabled:opacity-40",
      )}
    >
      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
      <span
        className={cn(
          "hidden lg:inline",
          isCompact && "text-[10px] font-medium",
        )}
      >
        New
      </span>
    </Button>
  );
}
