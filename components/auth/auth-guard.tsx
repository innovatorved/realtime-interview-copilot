"use client";

import {
  AlertTriangle,
  Ban,
  Check,
  Copy,
  ExternalLink,
  Loader2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { AppAnnouncements } from "@/components/announcements/AppAnnouncements";
import { PageHeading } from "@/components/shell/PageHeading";
import { PageMain } from "@/components/shell/PageMain";
import { Button } from "@/components/ui/button";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { resetAnalyticsUser, trackAnalyticsEvent } from "@/lib/analytics";
import {
  asAppSessionUser,
  authClient,
  signOutAndTrack,
} from "@/lib/auth-client";
import { onAccessChanged, onLogout, onSessionExpired } from "@/lib/auth-events";
import { copyToClipboard, openExternalUrl } from "@/lib/browser-utils";
import { APPROVAL_CONTACT_EMAIL, GITHUB_REPO_URL } from "@/lib/constant";
import { AuthWizard } from "./auth-wizard";
import { WaitingForApproval } from "./waiting-for-approval";

const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;

function SuspendedAccountCard() {
  const announce = useLiveAnnouncement();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">(
    "idle",
  );

  const handleCopyEmail = async () => {
    const ok = await copyToClipboard(APPROVAL_CONTACT_EMAIL);
    if (ok) {
      setCopyState("copied");
      announce("Email copied to clipboard");
      window.setTimeout(() => setCopyState("idle"), 2000);
    } else {
      setCopyState("error");
      announce("Could not copy email address to clipboard", "assertive");
    }
  };

  return (
    <PageMain className="flex min-h-screen items-center justify-center bg-surface-base/92 px-4 py-10">
      <div className="w-full max-w-md rounded-xl border border-border-default bg-surface-raised p-7 text-center shadow-[0_4px_12px_rgba(0,0,0,0.4),0_24px_48px_-16px_rgba(0,0,0,0.5)]">
        <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-[10px] border border-destructive/30 bg-destructive-muted text-destructive">
          <Ban className="h-5 w-5" />
        </div>
        <h1 className="m-0 text-[20px] font-semibold leading-tight tracking-[-0.3px] text-text-primary">
          Account suspended
        </h1>
        <p className="mt-2 text-[14px] leading-[1.55] text-text-secondary">
          Your account has been suspended. Contact the administrator if you
          believe this is an error.
        </p>

        <div className="mt-4 space-y-2.5 rounded-lg border border-border-subtle bg-surface-base p-3.5 text-left">
          <p className="m-0 text-[12px] leading-[1.55] text-text-secondary">
            Need help or want to appeal? Email us at{" "}
            <a
              href={`mailto:${APPROVAL_CONTACT_EMAIL}`}
              className="cursor-pointer font-mono text-info underline"
            >
              {APPROVAL_CONTACT_EMAIL}
            </a>{" "}
            or open an issue on GitHub.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs cursor-pointer"
              onClick={() => void handleCopyEmail()}
            >
              {copyState === "copied" ? (
                <>
                  <Check className="h-3.5 w-3.5 text-accent-text" aria-hidden />
                  Copied email
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden />
                  Copy email
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs cursor-pointer"
              onClick={() => void openExternalUrl(GITHUB_ISSUES_URL)}
            >
              GitHub Issues
              <ExternalLink className="h-3 w-3 opacity-70" aria-hidden />
            </Button>
          </div>
          {copyState === "error" && (
            <p role="status" className="m-0 text-[11px] text-destructive">
              Could not copy email address to clipboard.
            </p>
          )}
        </div>

        <button
          type="button"
          className="mt-5 cursor-pointer border-0 bg-transparent text-[13px] font-medium text-text-tertiary underline underline-offset-2 transition-colors hover:text-text-primary"
          onClick={() => {
            void signOutAndTrack();
          }}
        >
          Sign out
        </button>
      </div>
    </PageMain>
  );
}

function AuthLoadingShell() {
  return (
    <PageMain className="flex min-h-screen items-center justify-center bg-surface-base/92 px-4">
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-2.5 rounded-lg border border-border-default bg-surface-raised px-4 py-2.5 text-[13px] font-medium text-text-primary shadow-[0_4px_12px_rgba(0,0,0,0.5)]"
      >
        <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
        <PageHeading className="m-0 text-[13px] font-medium text-text-primary">
          Loading workspace<span aria-hidden>…</span>
        </PageHeading>
      </div>
    </PageMain>
  );
}

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const announce = useLiveAnnouncement();
  const { data: session, isPending, error, refetch } = authClient.useSession();
  const [mounted, setMounted] = useState(false);
  const [verifyingLogin, setVerifyingLogin] = useState(false);
  const [forcedSignedOut, setForcedSignedOut] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    return onLogout(() => {
      // Capture logout event and reset PostHog before clearing authentication
      // Pass true to also reset device_id so the device is considered new
      trackAnalyticsEvent("user_logged_out");
      resetAnalyticsUser();
      setForcedSignedOut(true);
      setVerifyingLogin(false);
    });
  }, []);

  // Mid-session expiry: the network layer (ricFetch) dispatches this when
  // an API call returns 401. Flip back to the sign-in wizard instead of
  // leaving the user stuck with inline errors.
  useEffect(() => {
    return onSessionExpired(() => {
      resetAnalyticsUser();
      setForcedSignedOut(true);
      setVerifyingLogin(false);
      announce("Session expired. Please sign in again.");
    });
  }, [announce]);

  // Mid-session license/approval revocation: any Worker control request
  // returning 403 BANNED_USER / PENDING_APPROVAL refreshes session status
  // immediately without polling.
  useEffect(() => {
    return onAccessChanged(() => {
      void refetch({ query: { disableCookieCache: true } });
    });
  }, [refetch]);

  if (!mounted || isPending || verifyingLogin) {
    return <AuthLoadingShell />;
  }

  const loggedIn = !forcedSignedOut && Boolean(session);

  if (error && !forcedSignedOut) {
    const msg = error instanceof Error ? error.message : String(error);
    return (
      <PageMain className="flex min-h-screen items-center justify-center bg-surface-base/92 px-4 py-10">
        <div className="w-full max-w-md rounded-xl border border-border-default bg-surface-raised p-7 text-center shadow-[0_4px_12px_rgba(0,0,0,0.4),0_24px_48px_-16px_rgba(0,0,0,0.5)]">
          <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-[10px] border border-destructive/30 bg-destructive-muted text-destructive">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h1 className="m-0 text-[20px] font-semibold leading-tight tracking-[-0.3px] text-text-primary">
            Couldn&apos;t verify your session
          </h1>
          <p className="mt-2 text-[14px] leading-[1.55] text-text-secondary">
            {msg}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => window.location.reload()}
            >
              Retry
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setForcedSignedOut(true);
                setVerifyingLogin(false);
              }}
            >
              Sign in again
            </Button>
          </div>
        </div>
      </PageMain>
    );
  }

  if (!loggedIn) {
    return (
      <AuthWizard
        onSuccess={() => {
          setForcedSignedOut(false);
          setVerifyingLogin(true);
          void Promise.resolve(
            refetch({ query: { disableCookieCache: true } }),
          ).finally(() => {
            setVerifyingLogin(false);
          });
        }}
      />
    );
  }

  const extendedUser = asAppSessionUser(session?.user);
  if (extendedUser?.isBanned) {
    return <SuspendedAccountCard />;
  }

  if (extendedUser && !extendedUser.isApproved) {
    return (
      <div className="flex min-h-screen flex-col">
        <AppAnnouncements className="mx-auto w-full max-w-3xl space-y-1.5 px-3 pt-3" />
        <div className="flex-1">
          <WaitingForApproval
            email={extendedUser.email ?? undefined}
            onCheckStatus={async () => {
              await refetch({ query: { disableCookieCache: true } });
            }}
          />
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
