"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

export type TabType = "copilot" | "ask-ai" | "notes" | "settings";

const COMPACT_MODE_STORAGE_KEY = "interview-copilot-compact-mode";

interface TabContextType {
  activeTab: TabType;
  setActiveTab: (tab: TabType) => void;
  compactMode: boolean;
  setCompactMode: (value: boolean) => void;
}

const TabContext = createContext<TabContextType | undefined>(undefined);

export function TabProvider({ children }: { children: ReactNode }) {
  const [activeTab, setActiveTab] = useState<TabType>("copilot");
  const [compactMode, setCompactModeState] = useState<boolean>(false);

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
    const onSetTab = (e: Event) => {
      const detail = (e as CustomEvent<TabType>).detail;
      if (
        detail === "copilot" ||
        detail === "ask-ai" ||
        detail === "notes" ||
        detail === "settings"
      ) {
        setActiveTab(detail);
      }
    };
    window.addEventListener("ric:set-tab", onSetTab);
    return () => window.removeEventListener("ric:set-tab", onSetTab);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (compactMode) return;
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === "KeyC") {
        e.preventDefault();
        setActiveTab("copilot");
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
  }, [compactMode]);

  const value = useMemo(
    () => ({ activeTab, setActiveTab, compactMode, setCompactMode }),
    [activeTab, compactMode, setCompactMode],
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
