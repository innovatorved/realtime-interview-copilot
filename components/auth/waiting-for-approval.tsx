"use client";

import { ArrowRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { LogoMark } from "@/components/brand/v-logo";
import { Button } from "@/components/ui/button";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { authClient, signOutAndTrack } from "@/lib/auth-client";
import { openExternalUrl } from "@/lib/browser-utils";
import {
  APP_DISPLAY_NAME,
  APPROVAL_CONTACT_EMAIL,
  GITHUB_REPO_URL,
} from "@/lib/constant";

function renderBodyWithLinks(text: string) {
  const urlRegex =
    /(https?:\/\/[^\s]+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g;
  const parts = text.split(urlRegex);
  return parts.map((part, idx) => {
    if (/^https?:\/\/[^\s]+$/.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          onClick={(e) => {
            e.preventDefault();
            void openExternalUrl(part);
          }}
          className="cursor-pointer break-all text-info underline"
        >
          {part}
        </a>
      );
    }
    if (/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(part)) {
      return (
        <a
          key={idx}
          href={`mailto:${part}`}
          className="cursor-pointer text-info underline"
        >
          {part}
        </a>
      );
    }
    return part;
  });
}

export function WaitingForApproval({
  email,
  onCheckStatus,
  onContinueLocal,
}: {
  email?: string;
  onCheckStatus?: () => Promise<void> | void;
  onContinueLocal?: () => void;
}) {
  const [checking, setChecking] = useState(false);

  const handleCheckStatus = async () => {
    if (checking) return;
    setChecking(true);
    trackAnalyticsEvent("approval_status_checked");
    try {
      if (onCheckStatus) {
        await onCheckStatus();
      } else {
        await authClient.getSession({
          fetchOptions: { query: { disableCookieCache: "true" } },
        });
      }
    } catch (err) {
      console.warn("Failed to check approval status:", err);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-surface-base/92 px-4 py-10">
      <div className="flex w-full max-w-md flex-col overflow-hidden rounded-xl border border-border-default bg-surface-raised backdrop-blur-xl shadow-[0_4px_12px_rgba(0,0,0,0.4),0_24px_48px_-16px_rgba(0,0,0,0.5)]">
        {/* Header */}
        <div className="flex shrink-0 items-start gap-2.5 px-[22px] pt-5 pb-3.5">
          <LogoMark size="sm" />
          <div className="min-w-0 flex-1">
            <div className="mb-0.5 flex items-center justify-between gap-2">
              <h1 className="m-0 text-[16px] font-semibold leading-tight tracking-[-0.2px] text-text-primary">
                Waiting for admin approval
              </h1>
              <span className="eco-pill eco-pill--blue shrink-0">
                <span className="h-1.5 w-1.5 rounded-full bg-info" />
                PENDING
              </span>
            </div>
            <p className="mt-1 text-[12px] leading-normal text-text-secondary">
              We received your access request{email ? " for " : ""}
              {email ? (
                <span className="font-medium text-text-primary">{email}</span>
              ) : null}
              . Access is currently being rolled out in batches.
            </p>
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col px-[22px] pb-5">
          <div className="mb-3 flex shrink-0 flex-wrap gap-2">
            {onContinueLocal && (
              <Button
                type="button"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={onContinueLocal}
              >
                Continue locally with API keys
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-2 text-xs"
              onClick={handleCheckStatus}
              disabled={checking}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`}
              />
              {checking ? "Checking…" : "Check status"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => void openExternalUrl("https://sso.vedgupta.in")}
            >
              SSO Portal
            </Button>
          </div>

          <div className="mb-4 space-y-2.5 rounded-lg border border-border-subtle bg-surface-base p-3.5">
            <p className="m-0 text-[12.5px] font-medium leading-normal text-text-primary">
              Hi there, thank you for reaching out and for your interest in{" "}
              {APP_DISPLAY_NAME}!
            </p>
            <p className="m-0 text-[12px] leading-[1.55] text-text-secondary">
              Could you please star our GitHub repository here:
              <br />
              {renderBodyWithLinks(GITHUB_REPO_URL)}
            </p>
            <p className="m-0 text-[12px] leading-[1.55] text-text-secondary">
              I (Ved) am reviewing requests and approving access for everyone in
              batches. If you need urgent access or have questions, feel free to
              email me directly at {renderBodyWithLinks(APPROVAL_CONTACT_EMAIL)}
              . You will also receive an email notification as soon as your
              account is approved.
            </p>
            <p className="m-0 text-[11.5px] leading-normal text-text-primary">
              Thanks so much for your patience and support!
              <br />
              <span className="font-medium text-text-primary">— Ved Gupta</span>
            </p>
          </div>

          <div className="border-t border-border-subtle/60 pt-2 text-center">
            <button
              type="button"
              onClick={() => {
                void signOutAndTrack();
              }}
              className="cursor-pointer border-0 bg-transparent px-2 py-1.5 text-[11.5px] font-medium text-text-tertiary transition-colors hover:text-text-primary"
            >
              Sign out of this account
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
