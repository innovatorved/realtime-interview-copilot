"use client";

import { ArrowLeft } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

export type SplitViewPane = "primary" | "secondary";
export type SplitViewMode = "master-detail" | "switcher";

export interface ResponsiveSplitViewProps {
  mode: SplitViewMode;
  primaryPane: ReactNode;
  secondaryPane: ReactNode;
  /** Controlled active pane on narrow viewports (< 768px). */
  activePane?: SplitViewPane;
  /** Initial active pane on narrow viewports (< 768px) when uncontrolled. */
  defaultActivePane?: SplitViewPane;
  onActivePaneChange?: (pane: SplitViewPane) => void;
  /** Accessible label for the `<aside>` landmark in master-detail mode. */
  primaryAriaLabel?: string;
  /** Accessible label for the secondary pane container. */
  secondaryAriaLabel?: string;
  /** Accessible label for the narrow-viewport segmented switcher tablist. */
  switcherAriaLabel?: string;
  /** Label for the primary pane tab in switcher mode. */
  primaryLabel?: string;
  /** Label for the secondary pane tab in switcher mode. */
  secondaryLabel?: string;
  /** Optional leading indicator/icon for the primary tab in switcher mode. */
  primaryTabIcon?: ReactNode;
  /** Optional leading indicator/icon for the secondary tab in switcher mode. */
  secondaryTabIcon?: ReactNode;
  /** Label for the narrow-viewport Back button in master-detail mode. */
  backLabel?: string;
  /** Optional current item/section title shown alongside the Back button on narrow viewports. */
  detailTitle?: string;
  /** Optional className for the outer wrapper. */
  className?: string;
  /** Optional className for the split panes container (especially useful in switcher mode). */
  panesClassName?: string;
  /** Optional className for the primary pane container. */
  primaryClassName?: string;
  /** Optional className for the secondary pane container. */
  secondaryClassName?: string;
}

function isNarrowViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(max-width: 767px)").matches;
}

export function ResponsiveSplitView({
  mode,
  primaryPane,
  secondaryPane,
  activePane: controlledActivePane,
  defaultActivePane = "primary",
  onActivePaneChange,
  primaryAriaLabel,
  secondaryAriaLabel,
  switcherAriaLabel = "Workspace pane",
  primaryLabel = "Primary",
  secondaryLabel = "Secondary",
  primaryTabIcon,
  secondaryTabIcon,
  backLabel = "Back",
  detailTitle,
  className,
  panesClassName,
  primaryClassName,
  secondaryClassName,
}: ResponsiveSplitViewProps) {
  const [uncontrolledActivePane, setUncontrolledActivePane] =
    useState<SplitViewPane>(defaultActivePane);
  const activePane = controlledActivePane ?? uncontrolledActivePane;

  const setActivePane = (next: SplitViewPane) => {
    if (controlledActivePane === undefined) {
      setUncontrolledActivePane(next);
    }
    onActivePaneChange?.(next);
  };

  const baseId = useId();
  const primaryTabId = `${baseId}-tab-primary`;
  const secondaryTabId = `${baseId}-tab-secondary`;
  const primaryPanelId = `${baseId}-panel-primary`;
  const secondaryPanelId = `${baseId}-panel-secondary`;

  const primaryAsideRef = useRef<HTMLElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const primaryTabRef = useRef<HTMLButtonElement>(null);
  const secondaryTabRef = useRef<HTMLButtonElement>(null);
  const prevPaneRef = useRef<SplitViewPane>(activePane);

  useEffect(() => {
    if (prevPaneRef.current === activePane) return;
    prevPaneRef.current = activePane;

    if (mode !== "master-detail" || !isNarrowViewport()) return;

    if (activePane === "secondary") {
      backButtonRef.current?.focus();
    } else {
      primaryAsideRef.current?.focus();
    }
  }, [activePane, mode]);

  const handleSwitcherKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }

    event.preventDefault();
    let nextPane: SplitViewPane;
    if (event.key === "Home") {
      nextPane = "primary";
    } else if (event.key === "End") {
      nextPane = "secondary";
    } else {
      nextPane = activePane === "primary" ? "secondary" : "primary";
    }

    setActivePane(nextPane);
    if (nextPane === "primary") {
      primaryTabRef.current?.focus();
    } else {
      secondaryTabRef.current?.focus();
    }
  };

  if (mode === "master-detail") {
    return (
      <div
        className={cn(
          "flex min-h-0 w-full flex-1 flex-col md:h-full md:flex-row md:overflow-hidden",
          className,
        )}
      >
        <aside
          ref={primaryAsideRef}
          aria-label={primaryAriaLabel}
          tabIndex={-1}
          className={cn(
            "min-h-0 w-full shrink-0 flex-col focus:outline-none md:flex md:h-full",
            activePane === "primary" ? "flex flex-1 md:flex-none" : "hidden",
            primaryClassName,
          )}
        >
          {primaryPane}
        </aside>

        <div
          aria-label={secondaryAriaLabel}
          className={cn(
            "min-h-0 min-w-0 flex-1 flex-col md:flex md:h-full",
            activePane === "secondary" ? "flex" : "hidden",
            secondaryClassName,
          )}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface-raised px-3 py-2 md:hidden">
            <button
              ref={backButtonRef}
              type="button"
              onClick={() => setActivePane("primary")}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{backLabel}</span>
            </button>
            {detailTitle && (
              <span className="min-w-0 truncate text-xs font-medium text-text-tertiary">
                {detailTitle}
              </span>
            )}
          </div>
          {secondaryPane}
        </div>
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 w-full flex-1 flex-col", className)}>
      <div
        role="tablist"
        aria-label={switcherAriaLabel}
        className="mb-2.5 grid shrink-0 grid-cols-2 gap-1 rounded-lg border border-border-default bg-surface-inset p-1 md:hidden"
      >
        <button
          ref={primaryTabRef}
          id={primaryTabId}
          type="button"
          role="tab"
          aria-selected={activePane === "primary"}
          aria-controls={primaryPanelId}
          tabIndex={activePane === "primary" ? 0 : -1}
          onClick={() => setActivePane("primary")}
          onKeyDown={handleSwitcherKeyDown}
          className={cn(
            "flex min-h-8 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
            activePane === "primary"
              ? "border border-border-default bg-surface-overlay font-medium text-accent-text shadow-xs"
              : "border border-transparent text-text-secondary hover:text-text-primary",
          )}
        >
          {primaryTabIcon}
          <span className="truncate">{primaryLabel}</span>
        </button>

        <button
          ref={secondaryTabRef}
          id={secondaryTabId}
          type="button"
          role="tab"
          aria-selected={activePane === "secondary"}
          aria-controls={secondaryPanelId}
          tabIndex={activePane === "secondary" ? 0 : -1}
          onClick={() => setActivePane("secondary")}
          onKeyDown={handleSwitcherKeyDown}
          className={cn(
            "flex min-h-8 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
            activePane === "secondary"
              ? "border border-border-default bg-surface-overlay font-medium text-accent-text shadow-xs"
              : "border border-transparent text-text-secondary hover:text-text-primary",
          )}
        >
          {secondaryTabIcon}
          <span className="truncate">{secondaryLabel}</span>
        </button>
      </div>

      <div
        className={cn(
          "relative flex min-h-0 flex-1 flex-col gap-0 md:flex-row md:overflow-hidden",
          panesClassName,
        )}
      >
        <div
          id={primaryPanelId}
          role="tabpanel"
          aria-labelledby={primaryTabId}
          className={cn(
            "min-h-0 min-w-0 flex-1 flex-col md:flex",
            activePane === "primary" ? "flex" : "hidden",
            primaryClassName,
          )}
        >
          {primaryPane}
        </div>

        <div
          id={secondaryPanelId}
          role="tabpanel"
          aria-labelledby={secondaryTabId}
          className={cn(
            "min-h-0 min-w-0 flex-1 flex-col md:flex",
            activePane === "secondary" ? "flex" : "hidden",
            secondaryClassName,
          )}
        >
          {secondaryPane}
        </div>
      </div>
    </div>
  );
}
