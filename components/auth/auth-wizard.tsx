"use client";

import {
  ArrowRight,
  Check,
  KeyRound,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { identifyAnalyticsUser, trackAnalyticsEvent } from "@/lib/analytics";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { LogoMark } from "@/components/brand/v-logo";
import { PageMain } from "@/components/shell/PageMain";
import {
  acceptCurrentTerms,
  CURRENT_TERMS_VERSION,
  hasAcceptedCurrentTerms,
  markCurrentTermsTracked,
  TermsPrivacyModal,
} from "@/components/legal/TermsPrivacyModal";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import { Modal } from "@/components/ui/modal";
import { authClient, setStoredSessionToken } from "@/lib/auth-client";
import { openExternalUrl } from "@/lib/browser-utils";
import { APP_DISPLAY_NAME, BACKEND_API_URL } from "@/lib/constant";
import { RIC_CLIENT_HEADER } from "@/lib/ric-fetch";
import { trackEvent } from "@/lib/session-tracking";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function generateRandomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

async function computePkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return toBase64Url(new Uint8Array(digest));
}

interface AuthWizardProps {
  onSuccess?: () => void;
}

export function AuthWizard({ onSuccess }: AuthWizardProps) {
  const [loading, setLoading] = useState(false);
  const [awaitingBrowser, setAwaitingBrowser] = useState(false);
  const [showManualTicket, setShowManualTicket] = useState(false);
  const [manualTicket, setManualTicket] = useState("");
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [termsModalOpen, setTermsModalOpen] = useState(false);
  const termsAcceptedRef = useRef(false);
  const exchangingRef = useRef(false);
  const awaitingBrowserRef = useRef(false);
  const pkceVerifierRef = useRef<string | null>(null);
  const ssoStateRef = useRef<string | null>(null);

  useEffect(() => {
    const accepted = hasAcceptedCurrentTerms();
    termsAcceptedRef.current = accepted;
    setTermsAccepted(accepted);
  }, []);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalTitle, setModalTitle] = useState("");
  const [modalMessage, setModalMessage] = useState("");
  const [modalTone, setModalTone] = useState<"info" | "error" | "success">(
    "info",
  );

  const termsCheckboxId = useId();
  const manualSsoPanelId = useId();
  const router = useRouter();

  const showModal = useCallback(
    (
      title: string,
      message: string,
      tone: "info" | "error" | "success" = "info",
    ) => {
      setModalTitle(title);
      setModalMessage(message);
      setModalTone(tone);
      setModalOpen(true);
    },
    [],
  );

  const handleSuccess = useCallback(() => {
    if (onSuccess) {
      onSuccess();
    } else {
      router.push("/");
    }
  }, [onSuccess, router]);

  const handleTermsChecked = useCallback((checked: boolean) => {
    termsAcceptedRef.current = checked;
    setTermsAccepted(checked);
    if (checked) {
      acceptCurrentTerms();
    }
  }, []);

  const clearPendingSsoAttempt = useCallback(() => {
    pkceVerifierRef.current = null;
    ssoStateRef.current = null;
    awaitingBrowserRef.current = false;
    setAwaitingBrowser(false);
  }, []);

  const exchangeTicket = useCallback(
    async (rawTicket: string, callbackState?: string | null) => {
      const cleaned = rawTicket.trim();
      if (!cleaned || exchangingRef.current) return;
      if (!termsAcceptedRef.current && !hasAcceptedCurrentTerms()) {
        showModal(
          "Terms & Data Policy required",
          "Please accept the Terms & Data Policy before completing sign-in.",
          "error",
        );
        return;
      }
      const codeVerifier = pkceVerifierRef.current;
      const expectedState = ssoStateRef.current;
      if (!codeVerifier || !expectedState) {
        showModal(
          "Start sign-in again",
          'No active sign-in attempt was found. If you restarted the app during sign-in, please click "Sign in with VedGupta SSO" to start again.',
          "error",
        );
        return;
      }
      if (callbackState !== undefined && callbackState !== expectedState) {
        return;
      }
      exchangingRef.current = true;
      setLoading(true);
      try {
        const res = await fetch(`${BACKEND_API_URL}/api/sso/desktop/exchange`, {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": RIC_CLIENT_HEADER,
          },
          body: JSON.stringify({
            ticket: cleaned,
            code_verifier: codeVerifier,
            state: expectedState,
          }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          token?: string;
          userId?: string;
          error?: { message?: string } | string;
        } | null;

        if (!res.ok || !data?.token) {
          const errMsg =
            (typeof data?.error === "object"
              ? data.error?.message
              : data?.error) ||
            "Could not complete VedGupta SSO sign-in. Please try again.";
          trackAnalyticsEvent("sso_signin_error", { error_message: errMsg });
          showModal("Sign in failed", errMsg, "error");
          setLoading(false);
          clearPendingSsoAttempt();
          exchangingRef.current = false;
          return;
        }

        setStoredSessionToken(data.token);
        const sessionRes = await authClient.getSession();
        const sessionUser = sessionRes?.data?.user as
          | { id?: string; email?: string; name?: string }
          | undefined;
        if (sessionUser?.id) {
          identifyAnalyticsUser(sessionUser.id, {
            email: sessionUser.email,
            name: sessionUser.name,
          });
        }
        trackAnalyticsEvent("user_signed_in", {
          method: "vedgupta_sso",
        });
        acceptCurrentTerms();
        trackEvent("terms_accepted", {
          metadata: { termsVersion: CURRENT_TERMS_VERSION },
        });
        markCurrentTermsTracked();
        clearPendingSsoAttempt();
        setLoading(false);
        exchangingRef.current = false;
        handleSuccess();
      } catch (e: unknown) {
        const msg =
          e instanceof Error ? e.message : "An unexpected error occurred";
        showModal("Something went wrong", msg, "error");
        setLoading(false);
        clearPendingSsoAttempt();
        exchangingRef.current = false;
      }
    },
    [clearPendingSsoAttempt, handleSuccess, showModal],
  );

  useEffect(() => {
    if (typeof window === "undefined" || !window.electronAPI?.onAuthCallback) {
      return;
    }
    return window.electronAPI.onAuthCallback((payload) => {
      if (!awaitingBrowserRef.current) {
        return;
      }
      const expectedState = ssoStateRef.current;
      if (!expectedState || !payload.state || payload.state !== expectedState) {
        return;
      }
      if (payload.error) {
        clearPendingSsoAttempt();
        setLoading(false);
        showModal(
          "SSO Authentication Failed",
          payload.error === "access_denied"
            ? "Access was denied or your account is awaiting approval on sso.vedgupta.in."
            : `Authentication failed (${payload.error}).`,
          "error",
        );
        return;
      }
      if (payload.ticket) {
        void exchangeTicket(payload.ticket, payload.state);
      }
    });
  }, [clearPendingSsoAttempt, exchangeTicket, showModal]);

  const announce = useLiveAnnouncement();
  const handleStartSso = async () => {
    if (!termsAcceptedRef.current) {
      showModal(
        "Terms & Data Policy required",
        "Please review and accept the Terms & Data Policy before signing in.",
        "info",
      );
      return;
    }
    acceptCurrentTerms();
    const codeVerifier = generateRandomBase64Url(32);
    const state = generateRandomBase64Url(32);
    const codeChallenge = await computePkceChallenge(codeVerifier);
    pkceVerifierRef.current = codeVerifier;
    ssoStateRef.current = state;
    awaitingBrowserRef.current = true;
    setAwaitingBrowser(true);
    announce(
      `Complete sign-in in your browser window. Once approved, you'll be redirected back to ${APP_DISPLAY_NAME} automatically.`,
    );
    const startParams = new URLSearchParams({
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    });
    const startUrl = `${BACKEND_API_URL}/api/sso/desktop/start?${startParams.toString()}`;
    await openExternalUrl(startUrl);
  };

  return (
    <PageMain className="flex min-h-screen w-full items-center justify-center bg-surface-base/92 px-4 py-10">
      <TermsPrivacyModal
        isOpen={termsModalOpen}
        onClose={() => setTermsModalOpen(false)}
        onAccept={() => handleTermsChecked(true)}
      />

      <Modal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title={modalTitle}
      >
        <p
          className={`m-0 text-[13.5px] leading-[1.55] ${
            modalTone === "error"
              ? "text-destructive"
              : modalTone === "success"
                ? "text-accent-text"
                : "text-text-primary"
          }`}
        >
          {modalMessage}
        </p>
        <div className="mt-5 flex justify-end">
          <Button type="button" size="sm" onClick={() => setModalOpen(false)}>
            OK
          </Button>
        </div>
      </Modal>

      <div className="w-full max-w-[380px] rounded-xl border border-border-default bg-surface-raised p-6 backdrop-blur-xl shadow-[0_4px_12px_rgba(0,0,0,0.35),0_24px_48px_-16px_rgba(0,0,0,0.45)]">
        <div className="mb-6">
          <div className="flex items-center justify-between mb-4">
            <LogoMark size="sm" />
            <span className="eco-pill eco-pill--green">
              <span className="w-1.5 h-1.5 rounded-full bg-accent" />
              VEDGUPTA SSO
            </span>
          </div>
          <h1 className="text-[19px] font-semibold text-text-primary tracking-[-0.025em]">
            {APP_DISPLAY_NAME}
          </h1>
          <p className="text-[13px] text-text-secondary mt-1">
            Sign in with your authorized VedGupta SSO account
          </p>
        </div>

        <div className="space-y-3.5">
          <div className="flex items-start gap-2.5 rounded-lg border border-border-default bg-surface-inset px-3 py-2.5 text-[11.5px] leading-snug text-text-secondary">
            <span className="relative mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
              <input
                id={termsCheckboxId}
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => handleTermsChecked(e.target.checked)}
                className="peer h-4 w-4 appearance-none rounded border border-border-strong bg-surface-elevated transition-colors checked:border-accent checked:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              />
              <Check
                aria-hidden
                className="pointer-events-none absolute h-3 w-3 text-accent-foreground opacity-0 transition-opacity peer-checked:opacity-100"
              />
            </span>
            <span className="min-w-0">
              <label htmlFor={termsCheckboxId} className="cursor-pointer">
                I agree to the{" "}
                <span className="font-medium text-text-primary">
                  Terms &amp; Data Policy
                </span>{" "}
                (v{CURRENT_TERMS_VERSION}). Local keys, audio &amp; transcripts
                never go to Admin servers.
              </label>{" "}
              <button
                type="button"
                onClick={() => setTermsModalOpen(true)}
                className="font-medium text-accent-text underline underline-offset-2 hover:opacity-90 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
              >
                Read policy
              </button>
            </span>
          </div>

          <Button
            onClick={() => void handleStartSso()}
            disabled={loading || !termsAccepted}
            className="w-full h-9 text-xs font-medium gap-2"
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5" />
            )}
            {loading
              ? "Completing sign-in…"
              : awaitingBrowser
                ? "Re-open VedGupta SSO in browser"
                : "Sign in with VedGupta SSO"}
            {!loading && <ArrowRight className="w-3.5 h-3.5" />}
          </Button>

          {awaitingBrowser && !loading && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-lg border border-border-default bg-surface-inset px-3 py-2 text-[12px] leading-relaxed text-text-secondary"
            >
              Complete sign-in in your browser window. Once approved,
              you&apos;ll be redirected back to {APP_DISPLAY_NAME}{" "}
              automatically.
            </div>
          )}

          <div className="pt-1">
            <button
              type="button"
              aria-expanded={showManualTicket}
              aria-controls={manualSsoPanelId}
              onClick={() => setShowManualTicket((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[11px] font-mono text-text-secondary hover:text-text-primary transition-colors cursor-pointer"
            >
              <KeyRound className="w-3 h-3" aria-hidden />
              {showManualTicket
                ? "Hide sign-in code input"
                : "Use one-time SSO code instead"}
            </button>

            {showManualTicket && (
              <div id={manualSsoPanelId} className="mt-2.5 space-y-2">
                <FormField
                  id="sso-ticket"
                  label="One-time SSO code"
                  labelClassName="text-[11px]"
                >
                  {(fieldProps) => (
                    <div className="flex gap-2">
                      <Input
                        {...fieldProps}
                        type="text"
                        placeholder="Paste SSO code…"
                        value={manualTicket}
                        onChange={(e) => setManualTicket(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter")
                            void exchangeTicket(manualTicket);
                        }}
                        className="h-8 text-xs font-mono bg-surface-inset"
                      />
                      <Button
                        type="button"
                        disabled={
                          !manualTicket.trim() || loading || !termsAccepted
                        }
                        onClick={() => void exchangeTicket(manualTicket)}
                        className="h-8 px-3 text-xs shrink-0"
                      >
                        Verify
                      </Button>
                    </div>
                  )}
                </FormField>
              </div>
            )}
          </div>
        </div>

        <p className="font-mono text-[10.5px] text-text-secondary text-center mt-6 pt-4 border-t border-border-subtle">
          Managed centrally via{" "}
          <button
            type="button"
            onClick={() => void openExternalUrl("https://sso.vedgupta.in")}
            className="underline text-text-primary hover:opacity-85 cursor-pointer"
          >
            sso.vedgupta.in
          </button>
        </p>
      </div>
    </PageMain>
  );
}
