"use client";

import { AlertCircle, AlertTriangle, Info } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

interface AlertBannerProps {
  message: string;
  onDismiss?: () => void;
  variant?: "error" | "warning" | "info";
  compact?: boolean;
  clickable?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  className?: string;
  action?: React.ReactNode;
}

const variantClasses = {
  error: "border-destructive/30 bg-destructive-muted text-destructive",
  warning: "border-warning/30 bg-warning/10 text-warning",
  info: "border-info/30 bg-info/10 text-info",
};

const variantHoverClasses = {
  error: "hover:bg-destructive/15",
  warning: "hover:bg-warning/15",
  info: "hover:bg-info/15",
};

export function AlertBanner({
  message,
  onDismiss,
  variant = "error",
  compact = false,
  clickable = false,
  onExpandedChange,
  className,
  action,
}: AlertBannerProps) {
  const textRef = useRef<HTMLParagraphElement | null>(null);
  const [expandedMessage, setExpandedMessage] = useState<string | null>(null);
  const [overflowMessage, setOverflowMessage] = useState<string | null>(null);

  const expanded = expandedMessage === message;
  const hasOverflow = overflowMessage === message;

  useEffect(() => {
    const el = textRef.current;
    if (!el || !compact || expanded) return;

    const measure = () => {
      const overflowing = el.scrollHeight > el.clientHeight + 1;
      setOverflowMessage(overflowing ? message : null);
    };

    const rafId = window.requestAnimationFrame(measure);
    if (typeof ResizeObserver === "undefined") {
      return () => window.cancelAnimationFrame(rafId);
    }

    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [compact, message, expanded]);

  const handleToggleExpanded = useCallback(() => {
    const nextExpanded = !expanded;
    setExpandedMessage(nextExpanded ? message : null);
    onExpandedChange?.(nextExpanded);
  }, [expanded, message, onExpandedChange]);

  const Icon =
    variant === "info" ? Info : compact ? AlertCircle : AlertTriangle;

  return (
    <div
      role="alert"
      data-clickable={clickable ? "" : undefined}
      className={cn(
        "flex items-start justify-between border",
        compact
          ? "gap-2.5 px-2.5 py-1.5 text-[11px]"
          : "gap-3 px-3.5 py-2.5 text-xs",
        variantClasses[variant],
        className,
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-1 items-start",
          compact ? "gap-2" : "gap-2.5",
        )}
      >
        <Icon
          className={cn(
            "shrink-0",
            compact ? "mt-0.5 h-3.5 w-3.5" : "mt-0.5 h-4 w-4",
          )}
          aria-hidden
        />
        <p
          ref={textRef}
          className={cn(
            "min-w-0 flex-1 leading-snug break-words whitespace-normal",
            compact && !expanded && "line-clamp-2",
          )}
        >
          {message}
        </p>
      </div>
      <div
        className={cn(
          "flex shrink-0 items-center",
          compact ? "gap-1" : "gap-1.5",
        )}
      >
        {compact && (hasOverflow || expanded) && (
          <button
            type="button"
            data-clickable={clickable ? "" : undefined}
            aria-expanded={expanded}
            className={cn(
              "rounded-md font-medium text-current transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              compact ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-1 text-xs",
              variantHoverClasses[variant],
            )}
            onClick={handleToggleExpanded}
          >
            {expanded ? "Less" : "Details"}
          </button>
        )}
        {action}
        {onDismiss && (
          <button
            type="button"
            data-clickable={clickable ? "" : undefined}
            className={cn(
              "rounded-md font-medium text-current opacity-85 transition-colors hover:opacity-100 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              compact ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-1 text-xs",
              variantHoverClasses[variant],
            )}
            onClick={onDismiss}
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}
