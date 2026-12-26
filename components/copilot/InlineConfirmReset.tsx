"use client";

import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const AUTO_CANCEL_MS = 5_000;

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

  const cancel = useCallback(() => {
    setConfirming(false);
  }, []);

  useEffect(() => {
    if (disabled && confirming) {
      setConfirming(false);
    }
  }, [disabled, confirming]);

  useEffect(() => {
    if (!confirming) return;

    groupRef.current?.focus();

    const timer = window.setTimeout(() => {
      setConfirming(false);
    }, AUTO_CANCEL_MS);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setConfirming(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [confirming]);

  const isCompact = size === "compact";

  if (confirming) {
    return (
      <div
        ref={groupRef}
        tabIndex={-1}
        role="group"
        aria-label="Confirm session reset"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            cancel();
          }
        }}
        className="inline-flex shrink-0 items-center gap-1 outline-none"
      >
        <Button
          type="button"
          variant="destructive"
          size="sm"
          onClick={() => {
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
          onClick={cancel}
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
      <RotateCcw className="h-3.5 w-3.5" />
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
