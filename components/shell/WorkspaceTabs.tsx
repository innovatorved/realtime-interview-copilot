"use client";

import { useMemo } from "react";
import type { TabType } from "@/components/TabContext";
import { formatShortcut, Kbd } from "@/components/ui/Kbd";
import { useRovingTablist } from "@/hooks/useRovingTablist";
import { cn } from "@/lib/utils";
import { WORKSPACE_TABS } from "@/lib/workspace-tabs";

type WorkspaceTabsVariant = "header" | "titlebar";

interface WorkspaceTabsProps {
  activeTab: TabType;
  onTabChange: (tab: TabType) => void;
  variant?: WorkspaceTabsVariant;
  className?: string;
  style?: React.CSSProperties;
}

export function WorkspaceTabs({
  activeTab,
  onTabChange,
  variant = "header",
  className,
  style,
}: WorkspaceTabsProps) {
  const isTitlebar = variant === "titlebar";
  const tabIds = useMemo(() => WORKSPACE_TABS.map((tab) => tab.id), []);
  const { getTabProps } = useRovingTablist({
    items: tabIds,
    activeId: activeTab,
    onSelect: onTabChange,
  });

  return (
    <div
      role="tablist"
      aria-label="Workspace"
      aria-orientation="horizontal"
      className={cn(
        "flex items-center",
        isTitlebar ? "gap-0" : "gap-1",
        className,
      )}
      style={style}
    >
      {WORKSPACE_TABS.map((tab) => {
        const Icon = tab.icon;
        const isActive = activeTab === tab.id;
        const rovingProps = getTabProps(tab.id);
        return (
          <button
            key={tab.id}
            type="button"
            id={`tab-${tab.id}`}
            role="tab"
            aria-selected={isActive}
            aria-controls={`panel-${tab.id}`}
            aria-keyshortcuts={`Alt+${tab.shortcutKey}`}
            title={`${tab.label} (${formatShortcut(["Alt", tab.shortcutKey])})`}
            onClick={() => onTabChange(tab.id)}
            {...rovingProps}
            className={cn(
              "relative inline-flex items-center gap-1.5 outline-none transition-colors duration-150",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-surface-raised",
              isTitlebar
                ? "px-2 py-1 text-[11px] font-medium sm:px-2.5"
                : "px-2 py-1.5 text-xs font-medium sm:px-3 sm:py-2",
              isActive
                ? "text-text-primary"
                : "text-text-tertiary hover:text-text-secondary",
            )}
          >
            <Icon
              className={cn(
                "shrink-0",
                isTitlebar ? "h-3 w-3" : "h-3.5 w-3.5",
                isActive ? "text-accent-text" : "opacity-80",
              )}
              aria-hidden
            />
            <span
              className={cn(
                isTitlebar
                  ? "sr-only md:not-sr-only md:whitespace-nowrap"
                  : "sr-only sm:not-sr-only sm:whitespace-nowrap",
              )}
            >
              {tab.label}
            </span>
            {isActive && (
              <>
                <span
                  className="absolute inset-x-1 -bottom-px h-0.5 rounded-full bg-accent"
                  aria-hidden
                />
                {!isTitlebar && (
                  <Kbd
                    keys={["Alt", tab.shortcutKey]}
                    size="xs"
                    className="hidden shrink-0 opacity-70 md:inline-flex"
                  />
                )}
              </>
            )}
            {isActive && isTitlebar && (
              <Kbd
                keys={["Alt", tab.shortcutKey]}
                size="xs"
                className="ml-0.5 hidden opacity-70 md:inline-flex"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
