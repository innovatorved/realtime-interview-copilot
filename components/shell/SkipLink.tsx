"use client";

import type { ComponentPropsWithoutRef, CSSProperties } from "react";
import { useCallback } from "react";
import { MAIN_CONTENT_ID } from "@/components/shell/PageMain";
import { cn } from "@/lib/utils";

export interface SkipLinkProps
  extends Omit<ComponentPropsWithoutRef<"a">, "href"> {
  targetId?: string;
}

const NO_DRAG_STYLE = { WebkitAppRegion: "no-drag" } as CSSProperties;

export function focusSkipTarget(targetId: string): boolean {
  if (typeof document === "undefined") return false;
  const target = document.getElementById(targetId);
  if (!target) return false;
  target.focus();
  if (typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ block: "start" });
  }
  return true;
}

export function SkipLink({
  targetId = MAIN_CONTENT_ID,
  className,
  style,
  onClick,
  onKeyDown,
  children = "Skip to main content",
  ...props
}: SkipLinkProps) {
  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (focusSkipTarget(targetId)) {
        event.preventDefault();
      }
      onClick?.(event);
    },
    [onClick, targetId],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLAnchorElement>) => {
      if (event.key === "Enter" && focusSkipTarget(targetId)) {
        event.preventDefault();
      }
      onKeyDown?.(event);
    },
    [onKeyDown, targetId],
  );

  return (
    <a
      href={`#${targetId}`}
      data-clickable
      data-no-drag
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      style={{ ...NO_DRAG_STYLE, ...style }}
      className={cn(
        "sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-2 focus:z-[60]",
        "focus:inline-flex focus:items-center focus:rounded-md focus:border focus:border-accent",
        "focus:bg-surface-elevated focus:px-3 focus:py-1.5 focus:text-xs focus:font-semibold",
        "focus:text-text-primary focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-ring",
        className,
      )}
      {...props}
    >
      {children}
    </a>
  );
}
