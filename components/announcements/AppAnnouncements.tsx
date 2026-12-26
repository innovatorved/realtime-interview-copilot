"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BottomRightOverlayPortal } from "@/components/shell/BottomRightOverlayStack";
import { Button } from "@/components/ui/button";
import { useDialogFocusRestore } from "@/components/ui/modal";
import { useAnnouncements } from "@/hooks/useAnnouncements";
import { useDismissOnEscape } from "@/hooks/useDismissOnEscape";
import { trackAnalyticsEvent } from "@/lib/analytics";
import type { AppAnnouncement, AnnouncementSeverity } from "@/lib/types";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  Megaphone,
  X,
} from "lucide-react";
import { openExternalUrl } from "@/lib/browser-utils";
import { cn } from "@/lib/utils";

const POPUP_SEEN_PREFIX = "interview-copilot-popup-seen:";

const SEVERITY_STYLES: Record<
  AnnouncementSeverity,
  { wrap: string; icon: string; ring: string }
> = {
  info: {
    wrap: "border-info/35 bg-surface-elevated text-text-primary",
    icon: "text-info",
    ring: "ring-1 ring-info/30",
  },
  success: {
    wrap: "border-accent/35 bg-surface-elevated text-text-primary",
    icon: "text-accent-text",
    ring: "ring-1 ring-accent/30",
  },
  warning: {
    wrap: "border-warning/35 bg-surface-elevated text-text-primary",
    icon: "text-warning",
    ring: "ring-1 ring-warning/30",
  },
  error: {
    wrap: "border-destructive/35 bg-surface-elevated text-text-primary",
    icon: "text-destructive",
    ring: "ring-1 ring-destructive/30",
  },
  announcement: {
    wrap: "border-accent/30 bg-surface-elevated text-text-primary",
    icon: "text-accent-text",
    ring: "ring-1 ring-accent/30",
  },
};

const SEVERITY_ICONS: Record<AnnouncementSeverity, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: AlertCircle,
  announcement: Megaphone,
};

function isSafeUrl(href: string | null | undefined): href is string {
  if (!href) return false;
  try {
    const u = new URL(href);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

interface AppAnnouncementsProps {
  /** Hide banners (e.g. in compact electron mode where space is tight). */
  hideBanners?: boolean;
  /** Hide popups (e.g. when another modal is already open). */
  hidePopups?: boolean;
  className?: string;
}

/**
 * Top-level container that renders any active banners and popups for
 * the current user. Drop a single instance near the root of the
 * authenticated app.
 */
export function AppAnnouncements({
  hideBanners,
  hidePopups,
  className,
}: AppAnnouncementsProps) {
  const { banners, popups, dismiss, dismissBannerLocal, ack } =
    useAnnouncements({ enabled: true, pollMs: 300_000 });

  const showBanners = !hideBanners && banners.length > 0;
  const showPopups = !hidePopups && popups.length > 0;
  const dismissableBanners = useMemo(
    () => (showBanners ? banners.filter((b) => b.dismissable) : []),
    [showBanners, banners],
  );

  const handleDismissBannersOnEscape = useCallback(() => {
    for (const banner of dismissableBanners) {
      dismissBannerLocal(banner.id);
    }
  }, [dismissBannerLocal, dismissableBanners]);

  useDismissOnEscape(
    !showPopups && dismissableBanners.length > 0,
    handleDismissBannersOnEscape,
  );

  if (!showBanners && !showPopups) return null;

  return (
    <>
      {showBanners && (
        <BottomRightOverlayPortal>
          {banners.map((b) => (
            <BannerItem
              key={b.id}
              announcement={b}
              className={className}
              onDismiss={() => dismissBannerLocal(b.id)}
              onAck={() => ack(b.id)}
            />
          ))}
        </BottomRightOverlayPortal>
      )}
      {showPopups && (
        <PopupQueue
          popups={popups}
          onDismiss={(id) => void dismiss(id)}
          onAck={(id) => ack(id)}
        />
      )}
    </>
  );
}

function BannerItem({
  announcement,
  className,
  onDismiss,
  onAck,
}: {
  announcement: AppAnnouncement;
  className?: string;
  onDismiss: () => void;
  onAck: () => void;
}) {
  const styles = SEVERITY_STYLES[announcement.severity] ?? SEVERITY_STYLES.info;
  const Icon = SEVERITY_ICONS[announcement.severity] ?? Info;

  useEffect(() => {
    onAck();
    // Run only once per announcement id; ack is also deduplicated in useAnnouncements.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [announcement.id]);

  return (
    <div
      role="status"
      className={cn(
        "pointer-events-auto order-2 flex w-full items-start gap-2.5 rounded-xl border px-3.5 py-3 text-xs shadow-[0_8px_24px_rgba(0,0,0,0.45)] animate-fade-in-scale",
        styles.wrap,
        className,
      )}
      data-clickable
    >
      <Icon
        className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", styles.icon)}
        aria-hidden
      />
      <div className="min-w-0 flex-1 space-y-1">
        {announcement.title && (
          <p className="font-semibold leading-snug text-text-primary">
            {announcement.title}
          </p>
        )}
        <p className="text-[11px] leading-relaxed text-text-secondary">
          {announcement.body}
        </p>
        {announcement.ctaLabel && isSafeUrl(announcement.ctaUrl) && (
          <button
            type="button"
            className="inline-flex items-center text-[11px] font-medium text-accent-text underline-offset-2 hover:underline cursor-pointer"
            onClick={() => {
              trackAnalyticsEvent("announcement_cta_clicked", {
                id: announcement.id,
                kind: announcement.kind,
                cta_label: announcement.ctaLabel,
              });
              void openExternalUrl(announcement.ctaUrl!);
            }}
          >
            {announcement.ctaLabel} →
          </button>
        )}
        {announcement.dismissable && (
          <p className="text-right font-mono text-[10px] text-text-tertiary">
            Esc to dismiss
          </p>
        )}
      </div>
      {announcement.dismissable && (
        <button
          type="button"
          aria-label="Dismiss"
          title="Dismiss (Esc)"
          onClick={onDismiss}
          className="-mr-1 -mt-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
          data-clickable
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export function PopupQueue({
  popups,
  onDismiss,
  onAck,
}: {
  popups: AppAnnouncement[];
  onDismiss: (id: string) => void;
  onAck: (id: string) => void;
}) {
  // Show one popup at a time so we don't stack modals on top of each
  // other. The user dismisses → we drop to the next one.
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const { onOpenAutoFocus, onCloseAutoFocus } = useDialogFocusRestore();

  // Hydrate "seen this session" from localStorage so the same popup
  // doesn't reappear immediately if the user opens another window.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const next = new Set<string>();
    for (const p of popups) {
      try {
        if (window.localStorage.getItem(POPUP_SEEN_PREFIX + p.id)) {
          next.add(p.id);
        }
      } catch {
        /* ignore */
      }
    }
    setSeen(next);
  }, [popups]);

  const visible = useMemo(
    () => popups.find((p) => !seen.has(p.id)) ?? null,
    [popups, seen],
  );

  const styles = visible
    ? (SEVERITY_STYLES[visible.severity] ?? SEVERITY_STYLES.info)
    : SEVERITY_STYLES.info;
  const Icon = visible ? (SEVERITY_ICONS[visible.severity] ?? Info) : Info;

  const markSeen = (id: string) => {
    try {
      window.localStorage.setItem(POPUP_SEEN_PREFIX + id, "1");
    } catch {
      /* ignore */
    }
    setSeen((prev) => {
      const n = new Set(prev);
      n.add(id);
      return n;
    });
  };

  const handleDismiss = () => {
    if (!visible) return;
    markSeen(visible.id);
    onDismiss(visible.id);
  };

  const handleAckOnly = () => {
    if (!visible) return;
    markSeen(visible.id);
    onAck(visible.id);
  };

  return (
    <Dialog.Root
      open={Boolean(visible)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && visible?.dismissable) {
          handleDismiss();
        }
      }}
    >
      {visible && (
        <Dialog.Portal>
          <Dialog.Overlay
            data-clickable
            className="fixed inset-0 z-[120] flex items-center justify-center bg-surface-base/80 p-4 backdrop-blur-sm animate-fade-in-scale"
          >
            <Dialog.Content
              data-clickable
              onOpenAutoFocus={onOpenAutoFocus}
              onCloseAutoFocus={onCloseAutoFocus}
              onEscapeKeyDown={(event) => {
                if (!visible.dismissable) {
                  event.preventDefault();
                }
              }}
              onPointerDownOutside={(event) => {
                if (!visible.dismissable) {
                  event.preventDefault();
                }
              }}
              onInteractOutside={(event) => {
                if (!visible.dismissable) {
                  event.preventDefault();
                }
              }}
              className={cn(
                "relative w-full max-w-md rounded-xl border border-border-default bg-surface-elevated/95 p-5 shadow-2xl backdrop-blur-md focus:outline-none",
                styles.ring,
              )}
            >
              {visible.dismissable && (
                <div className="mb-2 flex items-start justify-end">
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="Close"
                      className="ml-auto -mr-1.5 -mt-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </Dialog.Close>
                </div>
              )}
              <div className="flex items-start gap-3">
                <div
                  className={cn(
                    "h-10 w-10 shrink-0 rounded-full flex items-center justify-center border",
                    styles.wrap,
                  )}
                >
                  <Icon className={cn("h-5 w-5", styles.icon)} aria-hidden />
                </div>
                <div className="min-w-0 flex-1">
                  {visible.title ? (
                    <Dialog.Title className="mb-1 text-base font-semibold leading-tight text-text-primary">
                      {visible.title}
                    </Dialog.Title>
                  ) : (
                    <Dialog.Title className="sr-only">
                      Announcement
                    </Dialog.Title>
                  )}
                  <Dialog.Description asChild>
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-text-secondary">
                      {visible.body}
                    </p>
                  </Dialog.Description>
                  {visible.ctaLabel && isSafeUrl(visible.ctaUrl) && (
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      className="mt-3"
                      onClick={() => {
                        trackAnalyticsEvent("announcement_cta_clicked", {
                          id: visible.id,
                          kind: visible.kind,
                          cta_label: visible.ctaLabel,
                        });
                        void openExternalUrl(visible.ctaUrl!);
                        markSeen(visible.id);
                        onAck(visible.id);
                      }}
                    >
                      {visible.ctaLabel}
                    </Button>
                  )}
                </div>
              </div>
              <div className="mt-4 flex justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={visible.dismissable ? handleDismiss : handleAckOnly}
                >
                  Got it
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}
