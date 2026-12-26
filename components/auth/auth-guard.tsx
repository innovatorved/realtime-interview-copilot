"use client";

import { AlertTriangle, Ban, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { resetAnalyticsUser, trackAnalyticsEvent } from "@/lib/analytics";
import {
  asAppSessionUser,
  authClient,
  getStoredSessionToken,
  isApprovedSessionUser,
  signOutAndTrack,
} from "@/lib/auth-client";
import {
  dismissSignIn,
  onAccessChanged,
  onLogout,
  onSessionExpired,
  onSignInVisibilityChanged,
} from "@/lib/auth-events";
import {
  disableLocalMode,
  enableLocalMode,
  setCloudSyncActive,
  useLocalMode,
} from "@/lib/local-mode";
import { AuthWizard } from "./auth-wizard";

function AuthLoadingShell() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-base/92 px-4">
      <div className="flex items-center gap-2.5 rounded-lg border border-border-default bg-surface-raised px-4 py-2.5 text-[13px] font-medium text-text-primary shadow-[0_4px_12px_rgba(0,0,0,0.5)]">
        <Loader2 className="h-4 w-4 animate-spin text-accent" />
        Loading workspace…
      </div>
    </div>
  );
}

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { data: session, isPending, error, refetch } = authClient.useSession();
  const localModeEnabled = useLocalMode();
  const [mounted, setMounted] = useState(false);
  const [verifyingLogin, setVerifyingLogin] = useState(false);
  const [forcedSignedOut, setForcedSignedOut] = useState(false);
  const [signInRequested, setSignInRequested] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    return onSignInVisibilityChanged((open) => {
      setSignInRequested(open);
    });
  }, []);

  useEffect(() => {
    return onLogout(() => {
      // Capture logout event and reset PostHog before clearing authentication
      // Pass true to also reset device_id so the device is considered new
      trackAnalyticsEvent("user_logged_out");
      resetAnalyticsUser();
      setCloudSyncActive(false);
      disableLocalMode();
      setForcedSignedOut(true);
      setSignInRequested(false);
      setVerifyingLogin(false);
    });
  }, []);

  // Mid-session expiry: the network layer (ricFetch) dispatches this when
  // an API call returns 401 for an active cloud session. Flip back to the
  // sign-in wizard instead of leaving the user stuck with inline errors.
  useEffect(() => {
    return onSessionExpired(() => {
      resetAnalyticsUser();
      setCloudSyncActive(false);
      setForcedSignedOut(true);
      setSignInRequested(true);
      setVerifyingLogin(false);
    });
  }, []);

  // Mid-session license/approval revocation: any Worker control request
  // returning 403 BANNED_USER / PENDING_APPROVAL refreshes session status
  // immediately without polling.
  useEffect(() => {
    return onAccessChanged(() => {
      void refetch({ query: { disableCookieCache: true } });
    });
  }, [refetch]);

  const hasStoredToken = mounted && Boolean(getStoredSessionToken());
  const canFastPathLocal =
    mounted && localModeEnabled && !signInRequested && !hasStoredToken;

  if (!mounted || verifyingLogin || (isPending && !canFastPathLocal)) {
    return <AuthLoadingShell />;
  }

  const loggedIn = !forcedSignedOut && Boolean(session);
  const extendedUser = loggedIn ? asAppSessionUser(session?.user) : undefined;
  const approvedCloudUser = loggedIn && isApprovedSessionUser(session?.user);
  setCloudSyncActive(approvedCloudUser);

  if (extendedUser?.isBanned) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-base/92 px-4 py-10">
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
      </div>
    );
  }

  if (error && !forcedSignedOut && !localModeEnabled && hasStoredToken) {
    const msg = error instanceof Error ? error.message : String(error);
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-base/92 px-4 py-10">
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
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                enableLocalMode();
                setForcedSignedOut(false);
                dismissSignIn();
              }}
            >
              Continue locally
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => window.location.reload()}
            >
              Retry
            </Button>
            <Button
              type="button"
              variant="ghost"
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
      </div>
    );
  }

  if ((!loggedIn && !localModeEnabled) || (!loggedIn && signInRequested)) {
    return (
      <AuthWizard
        onContinueLocal={() => {
          enableLocalMode();
          setForcedSignedOut(false);
          dismissSignIn();
        }}
        onSuccess={() => {
          setForcedSignedOut(false);
          dismissSignIn();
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

  // Both approved cloud users, signed-in pending users (running in local BYOK
  // mode with a subtle cloud-sync pending notice), and local-only users unlock
  // the workspace directly.
  return <>{children}</>;
}
