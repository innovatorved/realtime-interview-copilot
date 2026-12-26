"use client";

import { Check, Copy, ExternalLink, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  PROVIDER_DOCS_URL,
  type SettingsSection,
} from "@/components/settings/constants";
import { Button } from "@/components/ui/button";
import { copyToClipboard, openExternalUrl } from "@/lib/browser-utils";
import type { ByokStatus } from "@/lib/byok-local";
import { APPROVAL_CONTACT_EMAIL, GITHUB_REPO_URL } from "@/lib/constant";
import {
  buildGitHubIssueUrl,
  collectDiagnostics,
  type DiagnosticsSnapshot,
  formatDiagnosticsReport,
} from "@/lib/diagnostics";
import { cn } from "@/lib/utils";

const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;

interface HelpSupportSectionProps {
  status: ByokStatus | null;
  isElectron: boolean;
  onNavigateSection: (section: SettingsSection) => void;
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
}

function getStatusDotTone(
  value: string,
): "accent" | "warning" | "destructive" | "neutral" {
  const lower = value.toLowerCase();
  if (lower.startsWith("granted") || lower.startsWith("active")) {
    return "accent";
  }
  if (lower.startsWith("denied") || lower.startsWith("restricted")) {
    return "destructive";
  }
  if (lower.startsWith("partial") || lower.startsWith("not determined")) {
    return "warning";
  }
  return "neutral";
}

export function HelpSupportSection({
  status,
  isElectron,
  onNavigateSection,
  onError,
  onInfo,
}: HelpSupportSectionProps) {
  const [snapshot, setSnapshot] = useState<DiagnosticsSnapshot | null>(null);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [copiedDiagnostics, setCopiedDiagnostics] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState(false);

  const loadDiagnostics = useCallback(async () => {
    const next = await collectDiagnostics({ byokStatus: status });
    setSnapshot(next);
    return next;
  }, [status]);

  useEffect(() => {
    void loadDiagnostics();
  }, [loadDiagnostics]);

  const handleCopyDiagnostics = async () => {
    onError(null);
    onInfo(null);
    const current = snapshot ?? (await loadDiagnostics());
    const report = formatDiagnosticsReport(current);
    const ok = await copyToClipboard(report);
    if (ok) {
      setCopiedDiagnostics(true);
      window.setTimeout(() => setCopiedDiagnostics(false), 2000);
    } else {
      onError("Could not copy diagnostics to clipboard.");
    }
  };

  const handleReportIssue = async () => {
    onError(null);
    const current = snapshot ?? (await loadDiagnostics());
    const issueUrl = buildGitHubIssueUrl({
      diagnostics: current,
    });
    void openExternalUrl(issueUrl);
  };

  const handleCheckScreenAccess = async () => {
    onError(null);
    onInfo(null);
    if (!isElectron || typeof window === "undefined") {
      onInfo("Screen capture permissions are managed in the desktop app.");
      return;
    }
    const api = window.electronAPI;
    if (!api?.screen?.getAccess) {
      onError("Screen access check is not available in this build.");
      return;
    }
    setCheckingAccess(true);
    try {
      const access = await api.screen.getAccess();
      await loadDiagnostics();
      if (access === "granted") {
        onInfo("Screen Recording permission is granted.");
      } else if (api.platform === "darwin" && api.screen.openSettings) {
        await api.screen.openSettings();
        onInfo(
          "Opened macOS Screen Recording settings. Grant access and relaunch the app.",
        );
      } else {
        onInfo(`Screen access status: ${access}.`);
      }
    } catch {
      onError("Could not check screen capture permissions.");
    } finally {
      setCheckingAccess(false);
    }
  };

  const handleCopyEmail = async () => {
    onError(null);
    onInfo(null);
    const ok = await copyToClipboard(APPROVAL_CONTACT_EMAIL);
    if (ok) {
      setCopiedEmail(true);
      window.setTimeout(() => setCopiedEmail(false), 2000);
    } else {
      onError("Could not copy email address to clipboard.");
    }
  };

  const screenTone = snapshot
    ? getStatusDotTone(snapshot.screenAccess)
    : "neutral";
  const shortcutsTone = snapshot
    ? getStatusDotTone(snapshot.globalShortcuts)
    : "neutral";

  const screenDescription = (() => {
    if (!isElectron) {
      return "Screen capture permissions are managed in the desktop app.";
    }
    if (snapshot?.screenAccess === "Granted") {
      return "macOS Screen Recording permission is granted.";
    }
    if (
      snapshot?.screenAccess === "Denied" ||
      snapshot?.screenAccess === "Restricted"
    ) {
      return "Screen Recording permission is blocked. Open System Settings and relaunch.";
    }
    return "Verify macOS Screen Recording permission for screenshot and audio capture.";
  })();

  return (
    <section className="w-full space-y-6">
      <header className="border-b border-border-subtle pb-4">
        <h2 className="text-[15px] font-semibold text-text-primary">
          Help &amp; Support
        </h2>
        <p className="mt-0.5 text-xs text-text-secondary">
          Troubleshoot common setup issues, copy redacted diagnostics, or
          contact support.
        </p>
      </header>

      {/* Card 1: Diagnostics Bundle */}
      <div className="space-y-4 rounded-lg border border-border-default bg-surface-elevated p-4">
        <div>
          <h3 className="text-xs font-semibold text-text-primary">
            Diagnostics Bundle
          </h3>
          <p className="mt-0.5 text-[11px] text-text-secondary">
            Safe environment summary with API keys removed.
          </p>
        </div>

        <div className="rounded-md border border-border-default bg-surface-inset px-3.5 py-2 font-mono text-[11px]">
          <div className="divide-y divide-border-subtle/70">
            <div className="flex items-center justify-between gap-3 py-1.5">
              <span className="text-text-secondary">App Version</span>
              <span className="text-text-primary">
                {snapshot?.appVersion ?? (isElectron ? "…" : "Web")}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 py-1.5">
              <span className="text-text-secondary">Platform</span>
              <span className="text-text-primary">
                {snapshot?.platform ?? "…"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 py-1.5">
              <span className="text-text-secondary">AI Provider</span>
              <span className="truncate text-right text-text-primary">
                {snapshot ? (
                  snapshot.aiConfigured ? (
                    <>
                      {snapshot.aiProvider}{" "}
                      <span className="text-accent-text">(Configured)</span>
                    </>
                  ) : (
                    <span className="text-warning">Not configured</span>
                  )
                ) : (
                  "…"
                )}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 py-1.5">
              <span className="text-text-secondary">Speech-to-Text</span>
              <span className="truncate text-right text-text-primary">
                {snapshot ? (
                  snapshot.sttConfigured ? (
                    <>
                      {snapshot.sttProvider}{" "}
                      <span className="text-accent-text">(Configured)</span>
                    </>
                  ) : (
                    <>
                      {snapshot.sttProvider}{" "}
                      <span className="text-warning">(Not configured)</span>
                    </>
                  )
                ) : (
                  "…"
                )}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 py-1.5">
              <span className="text-text-secondary">Screen Access</span>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  screenTone === "accent" && "text-accent-text",
                  screenTone === "warning" && "text-warning",
                  screenTone === "destructive" && "text-destructive",
                  screenTone === "neutral" && "text-text-secondary",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    screenTone === "accent" && "bg-accent",
                    screenTone === "warning" && "bg-warning",
                    screenTone === "destructive" && "bg-destructive",
                    screenTone === "neutral" && "bg-text-tertiary",
                  )}
                />
                {snapshot?.screenAccess ?? "…"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 py-1.5">
              <span className="text-text-secondary">Global Shortcuts</span>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  shortcutsTone === "accent" && "text-accent-text",
                  shortcutsTone === "warning" && "text-warning",
                  shortcutsTone === "destructive" && "text-destructive",
                  shortcutsTone === "neutral" && "text-text-secondary",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    shortcutsTone === "accent" && "bg-accent",
                    shortcutsTone === "warning" && "bg-warning",
                    shortcutsTone === "destructive" && "bg-destructive",
                    shortcutsTone === "neutral" && "bg-text-tertiary",
                  )}
                />
                {snapshot?.globalShortcuts ?? "…"}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => void handleCopyDiagnostics()}
            className="cursor-pointer"
          >
            {copiedDiagnostics ? (
              <>
                <Check className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                Copied to clipboard
              </>
            ) : (
              <>
                <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                Copy diagnostics
              </>
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleReportIssue()}
            className="cursor-pointer"
          >
            <ExternalLink className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            Report issue on GitHub
          </Button>
        </div>
      </div>

      {/* Card 2: Troubleshooting Quick Checks */}
      <div className="rounded-lg border border-border-default bg-surface-elevated p-4">
        <h3 className="mb-2 text-xs font-semibold text-text-primary">
          Troubleshooting Quick Checks
        </h3>
        <div className="divide-y divide-border-subtle">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-text-primary">
                API 401 or 404 setup errors
              </p>
              <p className="mt-0.5 text-[11px] text-text-secondary">
                Verify your provider base URL, API key, and model name.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void openExternalUrl(PROVIDER_DOCS_URL)}
              className="shrink-0 cursor-pointer"
            >
              Provider Docs
              <ExternalLink className="ml-1.5 h-3 w-3 opacity-70" aria-hidden />
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-text-primary">
                Screen capture permissions
              </p>
              <p className="mt-0.5 text-[11px] text-text-secondary">
                {screenDescription}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={checkingAccess}
              onClick={() => void handleCheckScreenAccess()}
              className="shrink-0 cursor-pointer"
            >
              {checkingAccess && (
                <RefreshCw
                  className="mr-1.5 h-3 w-3 animate-spin"
                  aria-hidden
                />
              )}
              Check Access
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-1">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-text-primary">
                Stealth mode or unresponsive window
              </p>
              <p className="mt-0.5 text-[11px] text-text-secondary">
                Reset overlay focus or review global shortcut bindings.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onNavigateSection("shortcuts")}
              className="shrink-0 cursor-pointer"
            >
              Open Shortcuts
            </Button>
          </div>
        </div>
      </div>

      {/* Card 3: Direct Support & Resources */}
      <div className="rounded-lg border border-border-default bg-surface-elevated p-4">
        <h3 className="mb-3 text-xs font-semibold text-text-primary">
          Direct Support &amp; Resources
        </h3>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void openExternalUrl(GITHUB_ISSUES_URL)}
              className="cursor-pointer"
            >
              GitHub Issues
              <ExternalLink className="ml-1.5 h-3 w-3 opacity-70" aria-hidden />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void openExternalUrl(PROVIDER_DOCS_URL)}
              className="cursor-pointer"
            >
              Provider Setup Docs
              <ExternalLink className="ml-1.5 h-3 w-3 opacity-70" aria-hidden />
            </Button>
          </div>

          <div className="inline-flex items-center gap-2 rounded-md border border-border-default bg-surface-inset px-2.5 py-1.5">
            <a
              href={`mailto:${APPROVAL_CONTACT_EMAIL}`}
              className="font-mono text-[11px] text-text-secondary transition-colors hover:text-text-primary"
            >
              {APPROVAL_CONTACT_EMAIL}
            </a>
            <button
              type="button"
              onClick={() => void handleCopyEmail()}
              title="Copy email address"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-accent-text transition-colors hover:bg-surface-overlay cursor-pointer"
            >
              {copiedEmail ? (
                <>
                  <Check className="h-3 w-3" aria-hidden />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" aria-hidden />
                  Copy
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
