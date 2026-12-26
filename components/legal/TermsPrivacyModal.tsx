"use client";

import {
  ChevronDown,
  Lock,
  Server,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/utils";

export const CURRENT_TERMS_VERSION = "2026-11";

const TERMS_ACCEPTED_VERSION_KEY = "ric.termsAcceptedVersion";
const TERMS_TRACKED_VERSION_KEY = "ric.termsTrackedVersion";

export function hasAcceptedCurrentTerms(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.localStorage.getItem(TERMS_ACCEPTED_VERSION_KEY) ===
      CURRENT_TERMS_VERSION
    );
  } catch {
    return false;
  }
}

export function acceptCurrentTerms(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      TERMS_ACCEPTED_VERSION_KEY,
      CURRENT_TERMS_VERSION,
    );
  } catch {
    /* localStorage unavailable */
  }
}

export function hasTrackedCurrentTerms(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.localStorage.getItem(TERMS_TRACKED_VERSION_KEY) ===
      CURRENT_TERMS_VERSION
    );
  } catch {
    return false;
  }
}

export function markCurrentTermsTracked(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      TERMS_TRACKED_VERSION_KEY,
      CURRENT_TERMS_VERSION,
    );
  } catch {
    /* localStorage unavailable */
  }
}

interface TermsPrivacyModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAccept?: () => void;
}

export function TermsPrivacyModal({
  isOpen,
  onClose,
  onAccept,
}: TermsPrivacyModalProps) {
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);

  const handleClose = () => {
    setShowTechnicalDetails(false);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Terms of Service & Data Privacy"
      className="max-w-xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/25 bg-accent-muted px-3 py-2 text-[11px] text-accent-text">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            Private Local Storage
          </span>
          <span className="font-mono text-[10px] opacity-90">
            Policy v{CURRENT_TERMS_VERSION}
          </span>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-label="Terms of Service and Data Privacy details"
          className="max-h-[60vh] space-y-2.5 overflow-y-auto pr-1.5 custom-scrollbar scroll-fade-y rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <section className="rounded-lg border border-border-subtle bg-surface-elevated p-3 space-y-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
              <Lock className="h-3.5 w-3.5 text-accent-text" />
              What Stays on Your Device
            </h3>
            <ul className="list-disc space-y-1 pl-4 text-[12px] leading-relaxed text-text-secondary">
              <li>
                <strong className="text-text-primary">Your API Keys:</strong>{" "}
                OpenAI, OpenAI-compatible, and Deepgram keys stay encrypted on
                this device and are never sent to our servers.
              </li>
              <li>
                <strong className="text-text-primary">Audio Streams:</strong>{" "}
                System audio and microphone dictation stream directly from your
                device to your chosen Speech-to-Text provider (OpenAI or
                Deepgram).
              </li>
              <li>
                <strong className="text-text-primary">
                  Live Transcripts &amp; Screenshots:
                </strong>{" "}
                Real-time transcripts and captured screenshots stay on your
                device and are sent only to your configured AI Provider when you
                request a response.
              </li>
              <li>
                <strong className="text-text-primary">
                  AI Prompts &amp; Answers:
                </strong>{" "}
                Custom system prompts, chat threads, and generated answers stay
                between your device and your configured AI Provider (omitted
                from backend logs and default PostHog analytics).
              </li>
            </ul>
            <div className="border-t border-border-subtle pt-2">
              <button
                type="button"
                aria-expanded={showTechnicalDetails}
                aria-controls="terms-technical-details"
                onClick={() => setShowTechnicalDetails((prev) => !prev)}
                className="flex w-full items-center justify-between py-0.5 text-[11px] font-medium text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
              >
                <span>Technical details</span>
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 transition-transform duration-150",
                    showTechnicalDetails && "rotate-180",
                  )}
                  aria-hidden
                />
              </button>
              {showTechnicalDetails && (
                <div
                  id="terms-technical-details"
                  className="mt-2 rounded-md border border-border-subtle bg-surface-inset p-2.5 text-[11px] leading-relaxed text-text-secondary"
                >
                  On desktop, API keys are encrypted locally using AES-256-GCM
                  in <code className="font-mono text-[10px]">byok.enc</code>,
                  sealed with your operating system&apos;s keychain where
                  available. In browser preview mode, keys are stored in browser{" "}
                  <code className="font-mono text-[10px]">localStorage</code>.
                  Requests connect directly from your machine to your configured
                  AI Provider and Speech-to-Text endpoints over TLS without
                  passing through our servers.
                </div>
              )}
            </div>
          </section>

          <section className="rounded-lg border border-border-subtle bg-surface-elevated p-3 space-y-1.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
              <Server className="h-3.5 w-3.5 text-info" />
              What We Collect (Account &amp; Diagnostics)
            </h3>
            <ul className="list-disc space-y-1 pl-4 text-[12px] leading-relaxed text-text-secondary">
              <li>
                <strong className="text-text-primary">
                  Account &amp; Access Control:
                </strong>{" "}
                VedGupta SSO identity, email address, display name, IP address,
                user-agent / device info, account approval status, ban
                enforcement, session revocation, and terms acceptance records (
                <code className="font-mono text-[10px]">/api/events/track</code>
                ; legacy{" "}
                <code className="font-mono text-[10px]">/api/sessions/*</code>{" "}
                routes are retired no-ops).
              </li>
              <li>
                <strong className="text-text-primary">
                  Account-Linked Usage Metadata:
                </strong>{" "}
                Provider and model names used, API host name, prompt/response
                character counts, audio seconds, latency, and sanitized error
                codes linked to your account (
                <code className="font-mono text-[10px]">/api/usage/report</code>
                ; API keys are scrubbed and blocked, and prompt/answer text is
                never stored).
              </li>
              <li>
                <strong className="text-text-primary">
                  App Diagnostics &amp; Analytics (PostHog):
                </strong>{" "}
                When signed in, PostHog identifies your profile with user ID,
                email, and display name, and receives pageviews, product events,
                desktop lifecycle logs, release version, unhandled errors, and
                metadata-only AI generation metrics (model, provider, latency,
                error flags) without prompt text, generated answers,
                transcripts, or API keys. Session recordings are disabled by
                default.
              </li>
              <li>
                <strong className="text-text-primary">
                  Cloud-Saved Workspace Items:
                </strong>{" "}
                Notes you explicitly save and Interview Context (resume text,
                job description, and interview notes) synced to your account.
              </li>
            </ul>
          </section>

          <section className="rounded-lg border border-border-subtle bg-surface-elevated p-3 space-y-1.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
              <ShieldAlert className="h-3.5 w-3.5 text-warning" />
              User Responsibilities
            </h3>
            <ul className="list-disc space-y-1 pl-4 text-[12px] leading-relaxed text-text-secondary">
              <li>
                You provide your own OpenAI, OpenAI-compatible, or Deepgram API
                keys and are solely responsible for provider billing, rate
                limits, and spend controls.
              </li>
              <li>
                You must comply with your chosen AI and transcription
                providers&apos; terms of service and acceptable use policies.
              </li>
              <li>
                You are responsible for obtaining any legally required recording
                or transcription consent from conversation participants and
                complying with applicable laws and policies.
              </li>
            </ul>
          </section>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-3">
          <span className="font-mono text-[10px] text-text-tertiary">
            Scroll to read all 3 sections
          </span>
          <div className="flex items-center gap-2">
            {onAccept && (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  onAccept();
                  handleClose();
                }}
              >
                Accept &amp; Continue
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant={onAccept ? "outline" : "default"}
              onClick={handleClose}
            >
              {onAccept ? "Close" : "Done"}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
