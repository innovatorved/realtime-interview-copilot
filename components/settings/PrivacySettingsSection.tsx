"use client";

import {
  CheckCircle2,
  ExternalLink,
  FileText,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { CURRENT_TERMS_VERSION } from "@/components/legal/TermsPrivacyModal";
import { SCREEN_RECORDING_OPEN_SETUP_EVENT } from "@/components/ScreenRecordingOnboard";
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
  const isMac =
    typeof window !== "undefined" && window.electronAPI?.platform === "darwin";

  const handleOpenScreenRecordingSetup = () => {
    window.dispatchEvent(new CustomEvent(SCREEN_RECORDING_OPEN_SETUP_EVENT));
  };

  const handleWipeAll = async () => {
    onError(null);
    onInfo(null);
    await clearByok();
    setConfirmWipe(false);
    onInfo("All local API keys cleared from disk.");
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
            Local credential protection, data policy disclosure, and credential
            wipe controls.
          </p>
        </div>
        {termsAccepted && (
          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-accent-text">
            <CheckCircle2 className="h-3 w-3" />
            Terms v{CURRENT_TERMS_VERSION}
          </span>
        )}
      </header>

      <div className="space-y-5">
        <div className="space-y-2 rounded-md border border-border-default bg-surface-elevated p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-primary">
              {isElectron
                ? status?.encryptionAvailable
                  ? "AES-256-GCM + OS Keychain Storage"
                  : "AES-256-GCM Local Encrypted Storage"
                : "Browser Local Storage Mode"}
            </span>
            <span className="eco-pill">
              <span
                aria-hidden
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  status?.encryptionAvailable || isElectron
                    ? "bg-accent"
                    : "bg-warning",
                )}
              />
              {status?.encryptionAvailable
                ? "OS Keychain Active"
                : isElectron
                  ? "Local File Key"
                  : "Browser Dev"}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-text-secondary">
            {isElectron
              ? "API keys are encrypted on your device in byok.enc using AES-256-GCM wrapped by your OS keychain where available. Keys, live audio, transcripts, screenshots, prompts, and AI/STT calls go directly from your device to OpenAI, OpenAI-compatible providers, or Deepgram — never through Worker or Admin servers."
              : "In browser mode, API keys are stored in localStorage for development. Keys, audio, transcripts, and prompts go directly to OpenAI, OpenAI-compatible providers, or Deepgram — never through Worker or Admin servers."}
          </p>
        </div>

        {isElectron && isMac && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border-subtle bg-surface-elevated px-4 py-3">
            <div>
              <p className="text-xs font-medium text-text-primary">
                Screen Recording Permission
              </p>
              <p className="text-[11px] text-text-tertiary">
                Required on macOS for system audio capture. Reopen the guided
                setup anytime.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={handleOpenScreenRecordingSetup}
            >
              <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
              Open Setup
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border-subtle bg-surface-elevated px-4 py-3">
          <div>
            <p className="text-xs font-medium text-text-primary">
              Terms &amp; Data Policy
            </p>
            <p className="text-[11px] text-text-tertiary">
              Review what stays 100% local vs. platform telemetry.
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

        <div className="space-y-3 rounded-md border border-destructive/25 bg-destructive-muted/40 p-4">
          <div>
            <p className="text-xs font-semibold text-destructive">
              Danger Zone
            </p>
            <p className="mt-0.5 text-[11px] text-text-secondary">
              Permanently deletes all saved OpenAI, OpenAI-compatible, and
              Deepgram keys from your device.
            </p>
          </div>

          {!confirmWipe ? (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => setConfirmWipe(true)}
            >
              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
              Clear all local keys
            </Button>
          ) : (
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
