"use client";

import { AlertTriangle, Ban, Loader2 } from "lucide-react";
import { resetAnalyticsUser, trackAnalyticsEvent } from "@/lib/analytics";
import { useEffect, useState } from "react";
import { AppAnnouncements } from "@/components/announcements/AppAnnouncements";
import { useTab } from "@/components/TabContext";
import { authClient, signOutAndTrack } from "@/lib/auth-client";
import { onAccessChanged, onSessionExpired } from "@/lib/auth-events";
import { authTokens as TOKEN } from "@/lib/design-tokens";
import { AuthWizard } from "./auth-wizard";
import { WaitingForApproval } from "./waiting-for-approval";

function AuthLoadingShell() {
  return (
    <div
      className="flex items-center justify-center min-h-screen px-4"
      style={{ backgroundColor: TOKEN.pageBg }}
    >
      <div
        className="flex items-center gap-2.5 px-4 py-2.5 rounded-lg"
        style={{
          backgroundColor: TOKEN.cardBg,
          border: `1px solid ${TOKEN.cardBorder}`,
          color: TOKEN.charcoal,
          fontSize: 13,
          fontWeight: 500,
          boxShadow: "0 4px 12px rgba(0,0,0,0.5)",
        }}
      >
        <Loader2
          className="h-4 w-4 animate-spin"
          style={{ color: TOKEN.accent }}
        />
        Loading workspace…
      </div>
    </div>
  );
}

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { data: session, isPending, error, refetch } = authClient.useSession();
  const { compactMode } = useTab();
  const [mounted, setMounted] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [forcedSignedOut, setForcedSignedOut] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (isPending) return;
    if (forcedSignedOut) return;
    setAuthenticated(Boolean(session));
  }, [session, isPending, forcedSignedOut]);

  useEffect(() => {
    const handleLogout = () => {
      // Capture logout event and reset PostHog before clearing authentication
      // Pass true to also reset device_id so the device is considered new
      trackAnalyticsEvent("user_logged_out");
      resetAnalyticsUser();
      setForcedSignedOut(true);
      setAuthenticated(false);
    };

    window.addEventListener("auth:logout", handleLogout);
    return () => {
      window.removeEventListener("auth:logout", handleLogout);
    };
  }, []);

  // Mid-session expiry: the network layer (ricFetch) dispatches this when
  // an API call returns 401. Flip back to the sign-in wizard instead of
  // leaving the user stuck with inline errors.
  useEffect(() => {
    return onSessionExpired(() => {
      resetAnalyticsUser();
      setForcedSignedOut(true);
      setAuthenticated(false);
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

  if (!mounted || isPending) {
    return <AuthLoadingShell />;
  }

  const loggedIn = !forcedSignedOut && (authenticated || Boolean(session));

  if (error && !forcedSignedOut) {
    const msg = error instanceof Error ? error.message : String(error);
    return (
      <div
        className="flex items-center justify-center min-h-screen px-4 py-10"
        style={{ backgroundColor: TOKEN.pageBg }}
      >
        <div
          className="w-full max-w-md text-center"
          style={{
            backgroundColor: TOKEN.cardBg,
            border: `1px solid ${TOKEN.cardBorder}`,
            borderRadius: 12,
            padding: 28,
            boxShadow:
              "0 4px 12px rgba(0,0,0,0.4), 0 24px 48px -16px rgba(0,0,0,0.5)",
          }}
        >
          <div
            className="mx-auto mb-4 flex h-11 w-11 items-center justify-center"
            style={{
              backgroundColor: TOKEN.errSoft,
              color: TOKEN.err,
              border: `1px solid ${TOKEN.errBorder}`,
              borderRadius: 10,
            }}
          >
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h1
            style={{
              color: TOKEN.ink,
              fontSize: 20,
              fontWeight: 600,
              letterSpacing: "-0.3px",
              margin: 0,
              lineHeight: 1.25,
            }}
          >
            Couldn&apos;t verify your session
          </h1>
          <p
            style={{
              color: TOKEN.slate,
              fontSize: 14,
              lineHeight: 1.55,
              margin: "8px 0 0",
            }}
          >
            {msg}
          </p>
          <div className="flex justify-center gap-2 mt-5">
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                backgroundColor: TOKEN.primary,
                color: TOKEN.onPrimary,
                border: "none",
                height: 36,
                padding: "0 14px",
                borderRadius: 8,
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = TOKEN.primaryHover;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = TOKEN.primary;
              }}
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => {
                setForcedSignedOut(true);
                setAuthenticated(false);
              }}
              style={{
                backgroundColor: "rgba(255,255,255,0.04)",
                color: TOKEN.ink,
                border: `1px solid ${TOKEN.hairlineStrong}`,
                height: 36,
                padding: "0 14px",
                borderRadius: 8,
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor =
                  "rgba(255,255,255,0.08)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor =
                  "rgba(255,255,255,0.04)";
              }}
            >
              Sign in again
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!loggedIn) {
    return (
      <AuthWizard
        onSuccess={() => {
          setForcedSignedOut(false);
          void refetch();
          setAuthenticated(true);
        }}
      />
    );
  }

  // Better Auth's generated user type doesn't include our custom
  // approval/ban columns. Narrow through a local interface rather than
  // suppressing TS errors so TS still catches misspellings.
  const extendedUser = session?.user as
    | { email: string; isBanned?: boolean; isApproved?: boolean }
    | undefined;
  if (extendedUser?.isBanned) {
    return (
      <div
        className="flex items-center justify-center min-h-screen px-4 py-10"
        style={{ backgroundColor: TOKEN.pageBg }}
      >
        <div
          className="w-full max-w-md text-center"
          style={{
            backgroundColor: TOKEN.cardBg,
            border: `1px solid ${TOKEN.cardBorder}`,
            borderRadius: 12,
            padding: 28,
            boxShadow:
              "0 4px 12px rgba(0,0,0,0.4), 0 24px 48px -16px rgba(0,0,0,0.5)",
          }}
        >
          <div
            className="mx-auto mb-4 flex h-11 w-11 items-center justify-center"
            style={{
              backgroundColor: TOKEN.errSoft,
              color: TOKEN.err,
              border: `1px solid ${TOKEN.errBorder}`,
              borderRadius: 10,
            }}
          >
            <Ban className="h-5 w-5" />
          </div>
          <h1
            style={{
              color: TOKEN.ink,
              fontSize: 20,
              fontWeight: 600,
              letterSpacing: "-0.3px",
              margin: 0,
              lineHeight: 1.25,
            }}
          >
            Account suspended
          </h1>
          <p
            style={{
              color: TOKEN.slate,
              fontSize: 14,
              lineHeight: 1.55,
              margin: "8px 0 0",
            }}
          >
            Your account has been suspended. Contact the administrator if you
            believe this is an error.
          </p>
          <button
            type="button"
            className="mt-5"
            onClick={() => {
              void signOutAndTrack();
            }}
            style={{
              backgroundColor: "transparent",
              color: TOKEN.steel,
              border: "none",
              fontSize: 13,
              fontWeight: 500,
              cursor: "pointer",
              textDecoration: "underline",
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = TOKEN.charcoal;
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = TOKEN.steel;
            }}
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  const announcementsOverlay = (
    <div
      className="fixed left-2 right-2 z-[80] pointer-events-none"
      style={{ top: "calc(env(safe-area-inset-top, 0px) + 44px)" }}
    >
      <div className="pointer-events-auto max-w-3xl mx-auto">
        <AppAnnouncements hideBanners={compactMode} />
      </div>
    </div>
  );

  if (extendedUser && !extendedUser.isApproved) {
    return (
      <>
        {announcementsOverlay}
        <WaitingForApproval
          email={extendedUser.email}
          onCheckStatus={async () => {
            await refetch({ query: { disableCookieCache: true } });
          }}
        />
      </>
    );
  }

  return (
    <>
      {announcementsOverlay}
      {children}
    </>
  );
}
