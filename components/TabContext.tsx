"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isEditableTarget } from "@/lib/browser-utils";

export type WorkspaceTabType = "copilot" | "mock" | "ask-ai" | "notes";
export type TabType = WorkspaceTabType | "settings";

const COMPACT_MODE_STORAGE_KEY = "interview-copilot-compact-mode";

interface TabContextType {
  activeTab: TabType;
  setActiveTab: (tab: TabType) => void;
  toggleSettings: () => void;
  exitSettings: () => void;
  compactMode: boolean;
  setCompactMode: (value: boolean) => void;
}

const TabContext = createContext<TabContextType | undefined>(undefined);

export function TabProvider({ children }: { children: ReactNode }) {
  const [activeTab, setActiveTabState] = useState<TabType>("copilot");
  const [compactMode, setCompactModeState] = useState<boolean>(false);
  const lastWorkspaceTabRef = useRef<WorkspaceTabType>("copilot");

  const setActiveTab = useCallback((tab: TabType) => {
    if (tab !== "settings") {
      lastWorkspaceTabRef.current = tab;
    }
    setActiveTabState(tab);
  }, []);

  const exitSettings = useCallback(() => {
    setActiveTabState(lastWorkspaceTabRef.current);
  }, []);

  const toggleSettings = useCallback(() => {
    setActiveTabState((prev) =>
      prev === "settings" ? lastWorkspaceTabRef.current : "settings",
    );
  }, []);

  // Hydrate compact mode preference from localStorage on mount.
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const stored = window.localStorage.getItem(COMPACT_MODE_STORAGE_KEY);
      if (stored === "1") setCompactModeState(true);
    } catch {
      /* localStorage unavailable */
    }
  }, []);

  const setCompactMode = useCallback((value: boolean) => {
    setCompactModeState(value);
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(
          COMPACT_MODE_STORAGE_KEY,
          value ? "1" : "0",
        );
      }
    } catch {
      /* localStorage unavailable */
    }
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (compactMode) return;
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (isEditableTarget(e.target)) {
        return;
      }

      if (e.code === "KeyC") {
        e.preventDefault();
        setActiveTab("copilot");
      } else if (e.code === "KeyM") {
        e.preventDefault();
        setActiveTab("mock");
      } else if (e.code === "KeyA") {
        e.preventDefault();
        setActiveTab("ask-ai");
      } else if (e.code === "KeyN") {
        e.preventDefault();
        setActiveTab("notes");
      } else if (e.code === "KeyS") {
        e.preventDefault();
        setActiveTab("settings");
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [compactMode, setActiveTab]);

  const value = useMemo(
    () => ({
      activeTab,
      setActiveTab,
      toggleSettings,
      exitSettings,
      compactMode,
      setCompactMode,
    }),
    [
      activeTab,
      setActiveTab,
      toggleSettings,
      exitSettings,
      compactMode,
      setCompactMode,
    ],
  );

  return <TabContext.Provider value={value}>{children}</TabContext.Provider>;
}

export function useTab() {
  const context = useContext(TabContext);
  if (context === undefined) {
    throw new Error("useTab must be used within a TabProvider");
  }
  return context;
}
