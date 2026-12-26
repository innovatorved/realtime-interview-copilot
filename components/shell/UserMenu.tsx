"use client";

import { LogIn, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { sessionDisplayName, sessionUserTitle } from "@/lib/session-display";
import { cn } from "@/lib/utils";

interface UserMenuProps {
  user?: { name?: string | null; email?: string | null } | null;
  pendingApproval?: boolean;
  onLogout?: () => void;
  onSignIn?: () => void;
  variant?: "header" | "titlebar";
  className?: string;
}

export function UserMenu({
  user,
  pendingApproval = false,
  onLogout,
  onSignIn,
  variant = "header",
  className,
}: UserMenuProps) {
  const isTitlebar = variant === "titlebar";

  if (!user) {
    return (
      <div
        className={cn(
          "flex min-w-0 items-center gap-1.5",
          !isTitlebar &&
            "rounded-md border border-border-subtle bg-surface-overlay/70 pl-2.5 pr-1 py-0.5",
          className,
        )}
      >
        <span
          className={cn(
            "inline-flex items-center gap-1.5 font-medium text-text-secondary whitespace-nowrap",
            isTitlebar ? "text-[10px]" : "text-xs",
          )}
          title="Running locally with your own API keys"
        >
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
            aria-hidden
          />
          <span>{isTitlebar ? "Local" : "Local mode"}</span>
        </span>
        {onSignIn && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              "shrink-0 gap-1 text-text-secondary hover:bg-surface-active hover:text-text-primary",
              isTitlebar ? "h-6 px-1.5 text-[10px]" : "h-7 px-2 text-xs",
            )}
            onClick={onSignIn}
            title="Sign in with VedGupta SSO for optional cloud sync"
          >
            <LogIn className={isTitlebar ? "h-3 w-3" : "h-3.5 w-3.5"} />
            <span>Sign in</span>
          </Button>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1.5",
        !isTitlebar &&
          "max-w-[16rem] rounded-md border border-border-subtle bg-surface-overlay/70 pl-2.5 pr-1 py-0.5",
        className,
      )}
    >
      <span
        className={cn(
          "min-w-0 truncate font-medium text-text-secondary",
          isTitlebar ? "text-[10px] mr-0.5" : "text-xs hidden sm:inline",
        )}
        title={sessionUserTitle(user)}
      >
        {sessionDisplayName(user)}
      </span>
      {pendingApproval && (
        <span
          className={cn(
            "shrink-0 rounded border border-info/30 bg-info/10 px-1.5 py-0.5 font-mono font-medium text-info",
            isTitlebar ? "text-[9px]" : "text-[10px]",
          )}
          title="Cloud sync pending approval — using local BYOK mode"
        >
          Local
        </span>
      )}
      {onLogout && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(
            "shrink-0 text-text-tertiary hover:bg-destructive-muted hover:text-destructive",
            isTitlebar ? "h-6 w-6" : "h-7 w-7",
          )}
          onClick={onLogout}
          title="Sign out"
          aria-label="Sign out"
        >
          <LogOut className={isTitlebar ? "h-3 w-3" : "h-3.5 w-3.5"} />
        </Button>
      )}
    </div>
  );
}
