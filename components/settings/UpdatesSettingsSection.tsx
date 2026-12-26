"use client";

import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useLiveAnnouncement } from "@/components/ui/LiveAnnouncer";
import type { UpdaterStatusPayload } from "@/electron";
import { copyToClipboard, openExternalUrl } from "@/lib/browser-utils";
import { cn } from "@/lib/utils";

const LATEST_RELEASE_URL =
  "https://github.com/innovatorved/realtime-interview-copilot/releases/latest";
const BREW_UPGRADE_CMD =
  "brew update && brew upgrade --cask realtime-interview-copilot";

function formatBytes(bytes?: number): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return "";
  }
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  return `${Math.round(kb)} KB`;
}

function formatSpeed(bps?: number): string {
  if (typeof bps !== "number" || !Number.isFinite(bps) || bps <= 0) return "";
  const mbps = bps / (1024 * 1024);
  if (mbps >= 1) return `${mbps.toFixed(1)} MB/s`;
  return `${Math.round(bps / 1024)} KB/s`;
}

interface UpdatesSettingsSectionProps {
  isElectron: boolean;
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
}

export function UpdatesSettingsSection({
  isElectron,
  onError,
  onInfo,
}: UpdatesSettingsSectionProps) {
  const announce = useLiveAnnouncement();
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatusPayload>({
    type: "idle",
  });
  const prevUpdaterTypeRef = useRef<UpdaterStatusPayload["type"]>(
    updaterStatus.type,
  );
  const [copiedBrew, setCopiedBrew] = useState(false);
  const [followSpaces, setFollowSpaces] = useState(true);
  const [savingSpaces, setSavingSpaces] = useState(false);

  const platform =
    typeof window !== "undefined" ? window.electronAPI?.platform : undefined;
  const isMac = platform === "darwin";

  useEffect(() => {
    if (!isElectron || typeof window === "undefined") return;
    const api = window.electronAPI;
    if (!api) return;

    if (api.updaterGetVersion) {
      void api.updaterGetVersion().then(setAppVersion);
    }
    if (api.updaterGetStatus) {
      void api.updaterGetStatus().then(setUpdaterStatus);
    }
    if (isMac && api.windowIsVisibleOnAllWorkspaces) {
      void api.windowIsVisibleOnAllWorkspaces().then(setFollowSpaces);
    }
    if (api.onUpdaterStatus) {
      return api.onUpdaterStatus(setUpdaterStatus);
    }
  }, [isElectron, isMac]);

  const handleCheck = async () => {
    onError(null);
    onInfo(null);
    const api = window.electronAPI;
    if (!api?.updaterCheck) return;
    setUpdaterStatus({ type: "checking" });
    try {
      const next = await api.updaterCheck();
      if (next && typeof next === "object" && "type" in next) {
        setUpdaterStatus(next);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUpdaterStatus({ type: "error", message: msg });
    }
  };

  const handleInstall = () => {
    const api = window.electronAPI;
    if (api?.updaterInstall) {
      void api.updaterInstall();
    } else {
      void api?.appRelaunch();
    }
  };

  const handleOpenReleases = () => {
    void openExternalUrl(LATEST_RELEASE_URL);
  };

  useEffect(() => {
    const prevType = prevUpdaterTypeRef.current;
    prevUpdaterTypeRef.current = updaterStatus.type;
    if (prevType === updaterStatus.type) return;

    switch (updaterStatus.type) {
      case "checking":
        announce("Checking for updates");
        break;
      case "not-available":
        announce(`You are on the latest version (v${updaterStatus.version}).`);
        break;
      case "available":
        announce(
          updaterStatus.manualOnly
            ? `Version v${updaterStatus.version} is available.`
            : `Version v${updaterStatus.version} is available — starting download.`,
        );
        break;
      case "downloading":
        announce(
          `Downloading${updaterStatus.version ? ` v${updaterStatus.version}` : " update"}.`,
        );
        break;
      case "downloaded":
        announce(
          `Version v${updaterStatus.version} is downloaded and ready to install.`,
        );
        break;
      case "error":
        announce(updaterStatus.message || "Update check failed.", "assertive");
        break;
      default:
        break;
    }
  }, [announce, updaterStatus]);

  const handleCopyBrew = async () => {
    const ok = await copyToClipboard(BREW_UPGRADE_CMD);
    if (ok) {
      setCopiedBrew(true);
      announce("Homebrew upgrade command copied to clipboard");
      window.setTimeout(() => setCopiedBrew(false), 2000);
    } else {
      onError("Could not copy command to clipboard.");
    }
  };

  const handleToggleFollowSpaces = async () => {
    const api = window.electronAPI;
    if (!api?.windowSetVisibleOnAllWorkspaces) return;
    setSavingSpaces(true);
    try {
      const next = await api.windowSetVisibleOnAllWorkspaces(!followSpaces);
      setFollowSpaces(next);
      onInfo(
        next
          ? "Window will now follow across macOS Desktops (Spaces)."
          : "Window will stay on its current macOS Desktop.",
      );
    } finally {
      setSavingSpaces(false);
    }
  };

  const isChecking = updaterStatus.type === "checking";
  const isDownloading = updaterStatus.type === "downloading";
  const percent =
    updaterStatus.type === "downloading"
      ? Math.max(0, Math.min(100, Math.round(updaterStatus.percent)))
      : 0;

  const statusPill = (() => {
    switch (updaterStatus.type) {
      case "checking":
        return { label: "Checking…", tone: "info" as const };
      case "available":
        return {
          label: `v${updaterStatus.version} available`,
          tone: "accent" as const,
        };
      case "downloading":
        return {
          label: `Downloading ${percent}%`,
          tone: "info" as const,
        };
      case "downloaded":
        return {
          label: `v${updaterStatus.version} ready`,
          tone: "accent" as const,
        };
      case "not-available":
        return { label: "Up to date", tone: "neutral" as const };
      case "error":
        return { label: "Check failed", tone: "destructive" as const };
      default:
        return { label: "Ready", tone: "neutral" as const };
    }
  })();

  return (
    <section className="w-full space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-text-primary">
            App &amp; Updates
          </h2>
          <p className="mt-0.5 text-xs text-text-secondary">
            Check for new releases, track download progress, and configure
            desktop window behavior.
          </p>
        </div>
        <span
          role="status"
          aria-live={isDownloading ? "off" : "polite"}
          className="eco-pill"
        >
          <span
            aria-hidden="true"
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              statusPill.tone === "accent" && "bg-accent",
              statusPill.tone === "info" && "bg-info",
              statusPill.tone === "destructive" && "bg-destructive",
              statusPill.tone === "neutral" && "bg-text-tertiary",
            )}
          />
          {statusPill.label}
        </span>
      </header>

      {/* Version & Update Status Card */}
      <div className="space-y-4 rounded-lg border border-border-default bg-surface-elevated p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-medium text-text-primary">
              Current version:{" "}
              <span className="font-mono">
                {appVersion ? `v${appVersion}` : isElectron ? "…" : "Web"}
              </span>
            </p>
            <p
              role={updaterStatus.type === "error" ? "alert" : "status"}
              aria-live={
                updaterStatus.type === "error" ? "assertive" : "polite"
              }
              className="mt-0.5 text-[11px] text-text-secondary"
            >
              {updaterStatus.type === "idle" &&
                (isElectron
                  ? "Automatic checks run on startup and every 8 hours."
                  : "Automatic updates are available in the macOS and Windows desktop app.")}
              {updaterStatus.type === "checking" &&
                "Checking GitHub Releases for a newer version…"}
              {updaterStatus.type === "not-available" &&
                `You are on the latest version (v${updaterStatus.version}).`}
              {updaterStatus.type === "available" &&
                (updaterStatus.manualOnly
                  ? `Version v${updaterStatus.version} is available. Update via Homebrew or GitHub Releases below.`
                  : `Version v${updaterStatus.version} is available — starting download…`)}
              {updaterStatus.type === "downloading" &&
                `Downloading${updaterStatus.version ? ` v${updaterStatus.version}` : " update"}…`}
              {updaterStatus.type === "downloaded" &&
                `Version v${updaterStatus.version} is downloaded and ready to install.`}
              {updaterStatus.type === "error" && updaterStatus.message}
            </p>
          </div>
        </div>

        {/* Live Download Progress Bar */}
        {updaterStatus.type === "downloading" && (
          <div className="space-y-1.5">
            <div
              role="progressbar"
              aria-label="Update download progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="h-2 w-full overflow-hidden rounded-full bg-surface-inset"
            >
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-200"
                style={{ width: `${percent}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-text-secondary">
              <span>{percent}%</span>
              <span>
                {[
                  updaterStatus.transferred && updaterStatus.total
                    ? `${formatBytes(updaterStatus.transferred)} / ${formatBytes(updaterStatus.total)}`
                    : "",
                  formatSpeed(updaterStatus.bytesPerSecond),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {isElectron && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void handleCheck()}
              disabled={isChecking || isDownloading}
            >
              {isChecking || isDownloading ? (
                <Loader2
                  className="mr-1.5 h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              )}
              {isChecking
                ? "Checking…"
                : isDownloading
                  ? `Downloading (${percent}%)`
                  : "Check for Updates"}
            </Button>
          )}

          {updaterStatus.type === "downloaded" && (
            <Button type="button" size="sm" onClick={handleInstall}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              Restart &amp; Install v{updaterStatus.version}
            </Button>
          )}

          <Button
            type="button"
            size="sm"
            variant={
              updaterStatus.type === "available" && updaterStatus.manualOnly
                ? "default"
                : "outline"
            }
            onClick={handleOpenReleases}
          >
            <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            GitHub Releases
            <ExternalLink className="ml-1.5 h-3 w-3" aria-hidden="true" />
          </Button>
        </div>

        {/* macOS Homebrew / Unsigned note */}
        {isMac && (
          <div className="space-y-2 border-t border-border-subtle pt-3">
            <p className="text-[11px] text-text-secondary">
              macOS beta builds are unsigned, so updates are installed via
              Homebrew or by downloading the latest DMG from GitHub Releases:
            </p>
            <div className="flex items-center justify-between gap-2 rounded-md border border-border-default bg-surface-inset px-2.5 py-1.5">
              <code className="truncate font-mono text-[11px] text-text-primary">
                {BREW_UPGRADE_CMD}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyBrew()}
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-text-secondary hover:bg-surface-overlay hover:text-text-primary cursor-pointer"
              >
                {copiedBrew ? (
                  <>
                    <Check
                      className="h-3 w-3 text-accent-text"
                      aria-hidden="true"
                    />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* macOS Desktop / Spaces Behavior */}
      {isMac && (
        <div className="flex items-start justify-between gap-4 rounded-lg border border-border-default bg-surface-elevated p-4">
          <div className="space-y-1">
            <h3 className="text-xs font-semibold text-text-primary">
              Follow across macOS Desktops &amp; Fullscreen Apps
            </h3>
            <p className="text-[11px] leading-relaxed text-text-secondary">
              Enabled by default whenever the overlay is pinned so it follows
              you across Spaces and floats above fullscreen browsers and meeting
              apps. Turn off to keep the overlay locked to one Desktop.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="Follow across macOS Desktops (Spaces)"
            aria-checked={followSpaces}
            disabled={savingSpaces}
            onClick={() => void handleToggleFollowSpaces()}
            className={cn(
              "relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface-elevated cursor-pointer",
              followSpaces
                ? "border-accent bg-accent"
                : "border-border-strong bg-surface-inset",
            )}
          >
            <span
              className={cn(
                "inline-block h-4 w-4 rounded-full bg-white shadow transition-transform",
                followSpaces ? "translate-x-6" : "translate-x-0.5",
              )}
            />
          </button>
        </div>
      )}
    </section>
  );
}
