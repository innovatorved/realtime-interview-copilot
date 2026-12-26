"use client";

import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";

interface AlertBannerProps {
  message: string;
  onDismiss?: () => void;
  variant?: "error" | "warning" | "info";
  className?: string;
  action?: React.ReactNode;
}

const variantClasses = {
  error: "border-destructive/30 bg-destructive-muted text-destructive",
  warning: "border-warning/30 bg-warning/10 text-warning",
  info: "border-info/30 bg-info/10 text-info",
};

export function AlertBanner({
  message,
  onDismiss,
  variant = "error",
  className,
  action,
}: AlertBannerProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border px-3 py-2 text-xs",
        variantClasses[variant],
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {variant === "warning" && (
          <AlertTriangle
            className="h-3.5 w-3.5 shrink-0 text-warning"
            aria-hidden
          />
        )}
        <span className="min-w-0 break-words">{message}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        {action}
        {onDismiss && (
          <button
            type="button"
            className="cursor-pointer text-current opacity-80 transition-opacity hover:opacity-100"
            onClick={onDismiss}
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}
