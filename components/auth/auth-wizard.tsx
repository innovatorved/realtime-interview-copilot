"use client";

import { ArrowRight, Check, KeyRound, Loader2, Shield } from "lucide-react";
import { useRouter } from "next/navigation";
import { identifyAnalyticsUser, trackAnalyticsEvent } from "@/lib/analytics";
import { useCallback, useEffect, useRef, useState } from "react";
import { LogoMark } from "@/components/brand/v-logo";
import {
  acceptCurrentTerms,
  CURRENT_TERMS_VERSION,
  hasAcceptedCurrentTerms,
  markCurrentTermsTracked,
  TermsPrivacyModal,
} from "@/components/legal/TermsPrivacyModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import {
  authClient,
  isApprovedSessionUser,
  setStoredSessionToken,
} from "@/lib/auth-client";
import { openExternalUrl } from "@/lib/browser-utils";
import { APP_DISPLAY_NAME, BACKEND_API_URL } from "@/lib/constant";
import { enableLocalMode, setCloudSyncActive } from "@/lib/local-mode";
import { RIC_CLIENT_HEADER } from "@/lib/ric-fetch";
import { trackEvent } from "@/lib/session-tracking";

interface AuthWizardProps {
  onSuccess?: () => void;
  onContinueLocal?: () => void;
}

export function AuthWizard({ onSuccess, onContinueLocal }: AuthWizardProps) {
  const [loading, setLoading] = useState(false);
  const [awaitingBrowser, setAwaitingBrowser] = useState(false);
  const [showManualTicket, setShowManualTicket] = useState(false);
  const [manualTicket, setManualTicket] = useState("");
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [termsModalOpen, setTermsModalOpen] = useState(false);
  const termsAcceptedRef = useRef(false);
  const exchangingRef = useRef(false);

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

  const exchangeTicket = useCallback(
    async (rawTicket: string) => {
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
          body: JSON.stringify({ ticket: cleaned }),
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
          setAwaitingBrowser(false);
          exchangingRef.current = false;
          return;
        }

        setStoredSessionToken(data.token);
        const sessionRes = await authClient.getSession();
        const sessionUser = sessionRes?.data?.user as
          | {
              id?: string;
              email?: string;
              name?: string;
              isBanned?: boolean;
              isApproved?: boolean;
            }
          | undefined;
        const approved = isApprovedSessionUser(sessionUser);
        setCloudSyncActive(approved);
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
        if (approved) {
          trackEvent("terms_accepted", {
            metadata: { termsVersion: CURRENT_TERMS_VERSION },
          });
          markCurrentTermsTracked();
        }
        setAwaitingBrowser(false);
        setLoading(false);
        exchangingRef.current = false;
        handleSuccess();
      } catch (e: unknown) {
        const msg =
          e instanceof Error ? e.message : "An unexpected error occurred";
        showModal("Something went wrong", msg, "error");
        setLoading(false);
        setAwaitingBrowser(false);
        exchangingRef.current = false;
      }
    },
    [handleSuccess, showModal],
  );

  useEffect(() => {
    if (typeof window === "undefined" || !window.electronAPI?.onAuthCallback) {
      return;
    }
    return window.electronAPI.onAuthCallback((payload) => {
      if (payload.error) {
        setAwaitingBrowser(false);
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
        void exchangeTicket(payload.ticket);
      }
    });
  }, [exchangeTicket, showModal]);

  const handleContinueLocal = () => {
    if (!termsAcceptedRef.current) {
      showModal(
        "Terms & Data Policy required",
        "Please review and accept the Terms & Data Policy before continuing.",
        "info",
      );
      return;
    }
    acceptCurrentTerms();
    enableLocalMode();
    trackAnalyticsEvent("local_mode_enabled", {
      termsVersion: CURRENT_TERMS_VERSION,
    });
    if (onContinueLocal) {
      onContinueLocal();
    } else {
      router.push("/");
    }
  };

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
    setAwaitingBrowser(true);
    const startUrl = `${BACKEND_API_URL}/api/sso/desktop/start`;
    await openExternalUrl(startUrl);
  };

  return (
    <div className="flex min-h-screen w-full flex-col justify-between bg-surface-base/92">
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

      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <section className="w-full max-w-[420px] rounded-xl border border-border-default bg-surface-raised p-6 backdrop-blur-xl shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
          {/* Card Header */}
          <header className="flex flex-col gap-2">
            <div className="flex items-center gap-2.5">
              <LogoMark size="sm" />
              <h1 className="text-[20px] font-semibold leading-tight tracking-[-0.015em] text-text-primary">
                {APP_DISPLAY_NAME}
              </h1>
            </div>
            <p className="text-[13px] leading-[1.45] text-text-secondary">
              Start right away with your own OpenAI or Deepgram keys. No account
              or approval required.
            </p>
          </header>

          {/* Terms & Data Policy Inset Box */}
          <div className="mt-5 rounded-xl border border-border-default bg-surface-inset p-3.5">
            <label className="flex items-start gap-3 text-[12.5px] leading-[1.45] text-text-secondary cursor-pointer select-none">
              <span className="relative mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
                <input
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
              <span>
                I agree to the{" "}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    setTermsModalOpen(true);
                  }}
                  className="font-medium text-accent-text underline underline-offset-2 hover:opacity-90 cursor-pointer"
                >
                  Terms &amp; Data Policy
                </button>{" "}
                (v{CURRENT_TERMS_VERSION}). Local keys, audio &amp; transcripts
                never go to Admin servers.
              </span>
            </label>
          </div>

          {/* Primary Action: Continue locally */}
          <div className="mt-4 flex flex-col gap-2">
            <Button
              type="button"
              onClick={handleContinueLocal}
              disabled={loading || !termsAccepted}
              className="h-10 w-full gap-2 text-[13px] font-medium"
            >
              <span>Continue locally with API keys</span>
              <ArrowRight className="h-4 w-4" />
            </Button>
            <p className="text-center text-[12px] leading-[1.45] text-text-secondary">
              Opens Settings to add your encrypted local keys. Runs 100% on your
              device.
            </p>
          </div>

          {/* Divider */}
          <div className="my-5 flex items-center gap-3">
            <div className="h-px flex-1 bg-border-default" />
            <span className="text-[12px] font-medium text-text-secondary">
              Optional cloud sync
            </span>
            <div className="h-px flex-1 bg-border-default" />
          </div>

          {/* Secondary Action: VedGupta SSO */}
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleStartSso()}
              disabled={loading || !termsAccepted}
              className="h-10 w-full gap-2 text-[13px] font-medium"
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Shield className="h-4 w-4 text-text-secondary" />
              )}
              <span>
                {loading
                  ? "Completing sign-in…"
                  : awaitingBrowser
                    ? "Re-open VedGupta SSO in browser"
                    : "Sign in with VedGupta SSO"}
              </span>
            </Button>
            <p className="text-center text-[12px] leading-[1.45] text-text-secondary">
              Sign in only if you want cross-device notes and interview context
              sync.
            </p>
          </div>

          {awaitingBrowser && !loading && (
            <div className="mt-3 rounded-lg border border-border-default bg-surface-inset px-3 py-2 text-[12px] leading-relaxed text-text-secondary">
              Complete sign-in in your browser window. Once signed in,
              you&apos;ll be redirected back to {APP_DISPLAY_NAME}{" "}
              automatically.
            </div>
          )}

          {/* Card Bottom Utility Row */}
          <div className="mt-5 border-t border-border-subtle pt-3.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowManualTicket((v) => !v)}
                className="inline-flex items-center gap-1.5 font-mono text-[11px] text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
              >
                <KeyRound className="h-3 w-3" />
                {showManualTicket
                  ? "Hide sign-in code input"
                  : "Use one-time SSO code instead"}
              </button>
              <button
                type="button"
                onClick={() => void openExternalUrl("https://sso.vedgupta.in")}
                className="font-mono text-[11px] text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
              >
                sso.vedgupta.in
              </button>
            </div>

            {showManualTicket && (
              <div className="mt-2.5 flex gap-2">
                <Input
                  id="sso-ticket"
                  type="text"
                  placeholder="Paste SSO code…"
                  value={manualTicket}
                  onChange={(e) => setManualTicket(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void exchangeTicket(manualTicket);
                  }}
                  className="h-8 bg-surface-inset font-mono text-xs"
                />
                <Button
                  type="button"
                  disabled={!manualTicket.trim() || loading || !termsAccepted}
                  onClick={() => void exchangeTicket(manualTicket)}
                  className="h-8 shrink-0 px-3 text-xs"
                >
                  Verify
                </Button>
              </div>
            )}
          </div>
        </section>
      </main>

      <footer className="flex w-full items-center justify-between border-t border-border-subtle bg-surface-base/80 px-6 py-3.5">
        <span className="font-mono text-[11px] text-text-tertiary">
          meetingcopilot.app
        </span>
        <button
          type="button"
          onClick={() => setTermsModalOpen(true)}
          className="text-[12px] text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
        >
          Privacy &amp; Local Storage
        </button>
      </footer>
    </div>
  );
}
