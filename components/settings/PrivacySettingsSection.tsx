"use client";

import {
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  FileText,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { CURRENT_TERMS_VERSION } from "@/components/legal/TermsPrivacyModal";
import { Button } from "@/components/ui/button";
import { type ByokStatus, clearByok } from "@/lib/byok-local";
import { cn } from "@/lib/utils";

interface PrivacySettingsSectionProps {
  status: ByokStatus | null;
  isElectron: boolean;
  termsAccepted: boolean;
  onOpenTerms: () => void;
  onCleared: () => Promise<void>;
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
}

export function PrivacySettingsSection({
  status,
  isElectron,
  termsAccepted,
  onOpenTerms,
  onCleared,
  onError,
  onInfo,
}: PrivacySettingsSectionProps) {
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);

  const handleWipeAll = async () => {
    onError(null);
    onInfo(null);
    await clearByok();
    setConfirmWipe(false);
    onInfo("All local API keys cleared from this device.");
    await onCleared();
  };

  return (
    <section className="w-full">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-text-primary">
            Privacy &amp; Data
          </h2>
          <p className="mt-0.5 text-xs text-text-secondary">
            How your API keys and audio are protected on this device.
          </p>
        </div>
        {termsAccepted && (
          <span
            title={`Policy v${CURRENT_TERMS_VERSION}`}
            className="inline-flex items-center gap-1.5 rounded-full bg-accent-muted px-2.5 py-1 text-[11px] font-medium text-accent-text"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Terms accepted
          </span>
        )}
      </header>

      <div className="space-y-5">
        <div className="space-y-3 rounded-lg border border-border-default bg-surface-elevated p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13px] font-medium text-text-primary">
              {isElectron ? "Private local storage" : "Browser preview storage"}
            </h3>
            <span className="eco-pill">
              <span
                aria-hidden
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  isElectron ? "bg-accent" : "bg-warning",
                )}
              />
              {isElectron ? "Protected on device" : "Browser preview"}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-text-secondary">
            {isElectron
              ? "Your API keys stay encrypted on this device and are sent directly to your chosen AI and transcription providers. Live audio, transcripts, and screenshots never pass through our servers."
              : "In browser preview mode, your API keys are stored locally in this browser and sent directly to your chosen AI and transcription providers. Live audio, transcripts, and screenshots never pass through our servers."}
          </p>
          <div className="border-t border-border-subtle pt-2.5">
            <button
              type="button"
              aria-expanded={showTechnicalDetails}
              aria-controls="privacy-technical-details"
              onClick={() => setShowTechnicalDetails((prev) => !prev)}
              className="flex w-full items-center justify-between py-0.5 text-xs font-medium text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
            >
              <span>Technical details</span>
              <ChevronDown
                className={cn(
                  "h-4 w-4 transition-transform duration-150",
                  showTechnicalDetails && "rotate-180",
                )}
                aria-hidden
              />
            </button>
            {showTechnicalDetails && (
              <div
                id="privacy-technical-details"
                className="mt-2.5 rounded-md border border-border-subtle bg-surface-inset p-3 text-xs leading-relaxed text-text-secondary"
              >
                {isElectron ? (
                  status?.encryptionAvailable ? (
                    <>
                      API keys are encrypted on this device using AES-256-GCM in{" "}
                      <code className="font-mono text-[11px]">byok.enc</code>{" "}
                      and sealed with your operating system&apos;s native
                      keychain service. Network requests are dispatched directly
                      from your machine to your configured provider endpoints
                      over TLS.
                    </>
                  ) : (
                    <>
                      API keys are encrypted on this device using AES-256-GCM in{" "}
                      <code className="font-mono text-[11px]">byok.enc</code>{" "}
                      using a local file key (OS keychain is unavailable on this
                      system). Network requests are dispatched directly from
                      your machine to your configured provider endpoints over
                      TLS.
                    </>
                  )
                ) : (
                  <>
                    In browser preview mode, API keys are stored in browser{" "}
                    <code className="font-mono text-[11px]">localStorage</code>{" "}
                    rather than the desktop encrypted keystore. Network requests
                    are dispatched directly from your browser to your configured
                    provider endpoints over TLS.
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-subtle bg-surface-elevated px-4 py-3.5">
          <div>
            <h3 className="text-[13px] font-medium text-text-primary">
              Terms &amp; Data Policy
            </h3>
            <p className="mt-0.5 text-[11px] text-text-secondary">
              Review what stays on your device and what account telemetry is
              collected.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={onOpenTerms}
          >
            <FileText className="mr-1.5 h-3.5 w-3.5" />
            View Policy
            <ExternalLink className="ml-1.5 h-3 w-3 opacity-70" />
          </Button>
        </div>

        <div className="space-y-3 rounded-lg border border-destructive/25 bg-destructive-muted/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold text-destructive">
                Clear saved keys
              </h3>
              <p className="mt-0.5 text-[11px] text-text-secondary">
                Remove all locally stored API keys from this device. You will
                need to re-enter them to use AI features.
              </p>
            </div>

            {!confirmWipe && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => setConfirmWipe(true)}
              >
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                Clear all local keys
              </Button>
            )}
          </div>

          {confirmWipe && (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => void handleWipeAll()}
              >
                Confirm wipe all keys
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setConfirmWipe(false)}
              >
                Cancel
              </Button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
