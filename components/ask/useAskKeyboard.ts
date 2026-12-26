"use client";

/** Shared Esc-priority handler for the Ask AI surfaces.
 *
 *  Both QuestionAssistant and CompactCopilot route Esc through the
 *  same priority list:
 *    1. cancel any active mic recording (incl. tap-toggle)
 *    2. abort the chat stream if one is in flight
 *    3. surface-specific fallback (clear composer / abort single-shot)
 *
 *  Mod+Shift+N starts a new chat on both surfaces.
 *
 *  Each surface supplies its own fallback because the secondary action
 *  differs: QuestionAssistant clears the composer, CompactCopilot
 *  aborts the legacy single-shot generation controller. */

import { useEffect, useRef } from "react";

interface UseAskKeyboardArgs {
  /** Gate the handler — typically `isActive` on the full surface, or
   *  `true` on compact where the surface is always interactive. */
  enabled?: boolean;
  isMicActive: boolean;
  isChatStreaming: boolean;
  onMicCancel: () => void;
  onChatAbort: () => void;
  onNewChat: () => void;
  /** Optional fallback Esc handler — runs only if neither the mic nor
   *  the chat stream consumed the keystroke. Return `true` if the key
   *  was handled (the consumer should call `e.preventDefault()` itself). */
  onEscapeFallback?: () => boolean | void;
}

export function useAskKeyboard({
  enabled = true,
  isMicActive,
  isChatStreaming,
  onMicCancel,
  onChatAbort,
  onNewChat,
  onEscapeFallback,
}: UseAskKeyboardArgs) {
  const stateRef = useRef({
    isMicActive,
    isChatStreaming,
    onMicCancel,
    onChatAbort,
    onNewChat,
    onEscapeFallback,
  });
  stateRef.current = {
    isMicActive,
    isChatStreaming,
    onMicCancel,
    onChatAbort,
    onNewChat,
    onEscapeFallback,
  };

  useEffect(() => {
    if (!enabled) return;
    const handler = (e: KeyboardEvent) => {
      const s = stateRef.current;
      const modKey = e.ctrlKey || e.metaKey;
      if (modKey && e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        s.onNewChat();
        return;
      }
      if (e.key !== "Escape") return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (s.isMicActive) {
        e.preventDefault();
        s.onMicCancel();
        return;
      }
      if (s.isChatStreaming) {
        e.preventDefault();
        s.onChatAbort();
        return;
      }
      const handled = s.onEscapeFallback?.();
      if (handled) {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [enabled]);
}
