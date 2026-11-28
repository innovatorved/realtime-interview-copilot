"use client";

import {
  BookOpen,
  LogOut,
  MessageSquare,
  Mic,
  Minimize2,
  PanelLeft,
  Settings,
} from "lucide-react";
import { useEffect, useState } from "react";
import { LogoMark } from "@/components/brand/v-logo";
import type { TabType } from "@/components/TabContext";
import { useTranscription } from "@/components/TranscriptionContext";
import { Button } from "@/components/ui/button";
import { formatShortcut } from "@/components/ui/Kbd";
import { getByokStatus, isByokReady } from "@/lib/byok-local";
import { APP_DISPLAY_NAME } from "@/lib/constant";
import { sessionDisplayName, sessionUserTitle } from "@/lib/session-display";
import { cn } from "@/lib/utils";

const SIDEBAR_COLLAPSED_KEY = "ric.sidebarCollapsed";

interface AppSidebarProps {
  activeTab: TabType;
  onTabChange: (tab: TabType) => void;
  onEnterCompact: () => void;
  user?: { name?: string | null; email?: string | null } | null;
  onLogout: () => void;
  isElectron: boolean;
}

function getInitials(user: { name?: string | null; email?: string | null }) {
  const label = sessionDisplayName(user).trim();
  if (!label) return "U";
  const parts = label.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return label.slice(0, 2).toUpperCase();
}

export function AppSidebar({
  activeTab,
  onTabChange,
  onEnterCompact,
  user,
  onLogout,
  isElectron,
}: AppSidebarProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [byokReady, setByokReady] = useState(true);
  const { isActive: isTranscribing } = useTranscription();

  useEffect(() => {
    try {
      if (window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1") {
        setCollapsed(true);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const refreshByok = () => {
      void getByokStatus()
        .then((s) => {
          if (!cancelled) setByokReady(isByokReady(s));
        })
        .catch(() => {
          /* ignore */
        });
    };
    refreshByok();
    window.addEventListener("byok:updated", refreshByok);
    return () => {
      cancelled = true;
      window.removeEventListener("byok:updated", refreshByok);
    };
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const workspaceItems: Array<{
    id: TabType;
    label: string;
    icon: typeof Mic;
    shortcutKey: string;
    liveDot?: boolean;
  }> = [
    {
      id: "copilot",
      label: "Copilot",
      icon: Mic,
      shortcutKey: "C",
      liveDot: isTranscribing,
    },
    { id: "ask-ai", label: "Ask AI", icon: MessageSquare, shortcutKey: "A" },
    { id: "notes", label: "Notes", icon: BookOpen, shortcutKey: "N" },
  ];

  return (
    <aside
      aria-label="Primary navigation"
      className={cn(
        "relative flex shrink-0 flex-col border-r border-border-default bg-surface-raised/90 select-none transition-[width] duration-150",
        collapsed ? "w-[56px]" : "w-[216px]",
      )}
    >
      {/* Top Header */}
      <div
        className={cn(
          "flex h-11 shrink-0 items-center border-b border-border-subtle px-3",
          collapsed ? "justify-center" : "justify-between gap-2",
        )}
      >
        {!collapsed && (
          <div className="flex min-w-0 items-center gap-2">
            {!isElectron && <LogoMark size="xs" />}
            <span className="truncate font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-text-tertiary">
              {isElectron ? "Workspace" : APP_DISPLAY_NAME}
            </span>
          </div>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={toggleCollapsed}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="h-7 w-7 shrink-0 text-text-tertiary hover:bg-surface-overlay hover:text-text-primary"
        >
          <PanelLeft className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Navigation Groups */}
      <nav className="flex-1 space-y-5 overflow-y-auto px-2 py-3 custom-scrollbar">
        <div>
          {!collapsed && (
            <p className="px-2 pb-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-text-tertiary">
              Workspace
            </p>
          )}
          <div role="tablist" aria-label="Workspace" className="space-y-0.5">
            {workspaceItems.map((item) => {
              const Icon = item.icon;
              const isSelected = activeTab === item.id;
              const shortcut = formatShortcut(["Alt", item.shortcutKey]);
              return (
                <button
                  key={item.id}
                  type="button"
                  id={`tab-${item.id}`}
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={`panel-${item.id}`}
                  onClick={() => onTabChange(item.id)}
                  title={collapsed ? `${item.label} (${shortcut})` : item.label}
                  className={cn(
                    "relative flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer",
                    collapsed && "justify-center px-0",
                    isSelected
                      ? "bg-surface-active text-text-primary font-medium before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-primary"
                      : "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
                  )}
                >
                  <Icon
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      isSelected ? "text-text-primary" : "text-text-tertiary",
                    )}
                    aria-hidden
                  />
                  {!collapsed && (
                    <>
                      <span className="truncate">{item.label}</span>
                      <span className="ml-auto flex items-center gap-1.5">
                        {item.liveDot && (
                          <span
                            className="h-1.5 w-1.5 rounded-full bg-accent"
                            title="Live session active"
                          />
                        )}
                        <span className="font-mono text-[10px] text-text-tertiary">
                          {shortcut}
                        </span>
                      </span>
                    </>
                  )}
                  {collapsed && item.liveDot && (
                    <span
                      className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-accent"
                      aria-hidden
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          {!collapsed && (
            <p className="px-2 pb-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-text-tertiary">
              System
            </p>
          )}
          <div className="space-y-0.5">
            <button
              type="button"
              id="tab-settings"
              role="tab"
              aria-selected={activeTab === "settings"}
              aria-controls="panel-settings"
              onClick={() => onTabChange("settings")}
              title={
                collapsed
                  ? `Settings (${formatShortcut(["Alt", "S"])})`
                  : "Settings"
              }
              className={cn(
                "relative flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer",
                collapsed && "justify-center px-0",
                activeTab === "settings"
                  ? "bg-surface-active text-text-primary font-medium before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-primary"
                  : "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
              )}
            >
              <Settings
                className={cn(
                  "h-3.5 w-3.5 shrink-0",
                  activeTab === "settings"
                    ? "text-text-primary"
                    : "text-text-tertiary",
                )}
                aria-hidden
              />
              {!collapsed && (
                <>
                  <span className="truncate">Settings</span>
                  <span className="ml-auto flex items-center gap-1.5">
                    {!byokReady && (
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-warning"
                        title="API keys required"
                      />
                    )}
                    <span className="font-mono text-[10px] text-text-tertiary">
                      {formatShortcut(["Alt", "S"])}
                    </span>
                  </span>
                </>
              )}
              {collapsed && !byokReady && (
                <span
                  className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-warning"
                  aria-hidden
                />
              )}
            </button>

            <button
              type="button"
              onClick={onEnterCompact}
              title="Switch to Compact HUD overlay"
              className={cn(
                "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-xs text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary cursor-pointer",
                collapsed && "justify-center px-0",
              )}
            >
              <Minimize2
                className="h-3.5 w-3.5 shrink-0 text-text-tertiary"
                aria-hidden
              />
              {!collapsed && <span className="truncate">Compact HUD</span>}
            </button>
          </div>
        </div>
      </nav>

      {/* Bottom Profile Footer */}
      {user && (
        <div className="border-t border-border-subtle p-2.5">
          <div
            className={cn(
              "flex items-center gap-2",
              collapsed ? "flex-col justify-center" : "justify-between",
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <div
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] border border-border-strong bg-surface-elevated font-mono text-[11px] font-semibold text-text-primary"
                title={sessionUserTitle(user)}
              >
                {getInitials(user)}
              </div>
              {!collapsed && (
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-text-primary">
                    {sessionDisplayName(user)}
                  </p>
                  {user.email && (
                    <p className="truncate text-[10px] text-text-tertiary">
                      {user.email}
                    </p>
                  )}
                </div>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onLogout}
              title="Sign out"
              aria-label="Sign out"
              className="h-7 w-7 shrink-0 text-text-tertiary hover:bg-destructive-muted hover:text-destructive"
            >
              <LogOut className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}
    </aside>
  );
}
