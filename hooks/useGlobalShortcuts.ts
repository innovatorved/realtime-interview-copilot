"use client";

import { useEffect, useRef } from "react";
import type { useTab } from "@/components/TabContext";
import {
  useTranscriptionActions,
  useTranscriptionSession,
} from "@/components/TranscriptionContext";
import type { GlobalShortcutAction } from "@/electron";

export const GLOBAL_SHORTCUT_DOM_EVENT = "copilot:global-action";

const SCROLL_STEP_PX = 240;

function scrollVisibleOutput(direction: "up" | "down"): void {
  const candidates = document.querySelectorAll<HTMLElement>(
    "[data-copilot-scroll]",
  );
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      el.scrollBy({
        top: direction === "down" ? SCROLL_STEP_PX : -SCROLL_STEP_PX,
        behavior: "smooth",
      });
      return;
    }
  }
}

interface UseGlobalShortcutsArgs {
  compactMode: boolean;
  byokReady: boolean;
  activeTab: ReturnType<typeof useTab>["activeTab"];
  setActiveTab: ReturnType<typeof useTab>["setActiveTab"];
}

/** Bridge OS-level Electron global shortcuts (`globalShortcut`) to renderer
 *  actions. Because Electron intercepts these shortcuts at the OS level,
 *  they fire even when a browser/webpage has focus and never steal focus. */
export function useGlobalShortcuts({
  compactMode,
  byokReady,
  activeTab,
  setActiveTab,
}: UseGlobalShortcutsArgs): void {
  const { isActive, isBusy } = useTranscriptionSession();
  const { startSession, stopSession, toggleSystemChannel, toggleMicChannel } =
    useTranscriptionActions();

  const latestRef = useRef({
    compactMode,
    byokReady,
    activeTab,
    setActiveTab,
    isActive,
    isBusy,
    startSession,
    stopSession,
    toggleSystemChannel,
    toggleMicChannel,
  });
  latestRef.current = {
    compactMode,
    byokReady,
    activeTab,
    setActiveTab,
    isActive,
    isBusy,
    startSession,
    stopSession,
    toggleSystemChannel,
    toggleMicChannel,
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const api = window.electronAPI;
    if (!api?.shortcuts?.onAction) return;

    const pendingTimers = new Set<number>();

    const dispatchDomAction = (
      action: GlobalShortcutAction,
      deferForTabSwitch: boolean,
    ) => {
      const fire = () => {
        window.dispatchEvent(
          new CustomEvent<GlobalShortcutAction>(GLOBAL_SHORTCUT_DOM_EVENT, {
            detail: action,
          }),
        );
      };
      if (deferForTabSwitch) {
        const id = window.setTimeout(() => {
          pendingTimers.delete(id);
          fire();
        }, 0);
        pendingTimers.add(id);
      } else {
        fire();
      }
    };

    const off = api.shortcuts.onAction((action) => {
      const state = latestRef.current;

      if (action === "scroll-up") {
        scrollVisibleOutput("up");
        return;
      }
      if (action === "scroll-down") {
        scrollVisibleOutput("down");
        return;
      }
      if (action === "toggle-system-audio") {
        state.toggleSystemChannel();
        return;
      }
      if (action === "toggle-mic-audio") {
        void state.toggleMicChannel();
        return;
      }
      if (action === "toggle-read-aloud") {
        dispatchDomAction(action, false);
        return;
      }

      if (!state.byokReady) return;

      if (action === "toggle-transcription") {
        if (state.isActive) {
          state.stopSession();
        } else if (!state.isBusy) {
          void state.startSession();
        }
        return;
      }

      if (action === "generate-answer" || action === "generate-summary") {
        const needsTabSwitch =
          !state.compactMode && state.activeTab !== "copilot";
        if (needsTabSwitch) {
          state.setActiveTab("copilot");
        }
        dispatchDomAction(action, needsTabSwitch);
        return;
      }

      if (
        action === "toggle-ask-mic" ||
        action === "solve-ask" ||
        action === "clear-ask-screenshots"
      ) {
        const needsTabSwitch =
          !state.compactMode && state.activeTab !== "ask-ai";
        if (needsTabSwitch) {
          state.setActiveTab("ask-ai");
        }
        dispatchDomAction(action, needsTabSwitch);
      }
    });

    return () => {
      off();
      for (const id of pendingTimers) {
        window.clearTimeout(id);
      }
      pendingTimers.clear();
    };
  }, []);
}
