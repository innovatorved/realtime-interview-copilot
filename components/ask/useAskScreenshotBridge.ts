"use client";

/** Shared listener for the `ask-ai:attach-screenshot` custom event.
 *
 *  Both QuestionAssistant and CompactCopilot listen for the global
 *  screenshot capture event and append the resulting data URL to the
 *  current image attachments. This hook centralizes the listener so
 *  the two surfaces don't drift on validation or focus semantics.
 *
 *  Behavior preserved verbatim:
 *    1. Ignore invalid data URLs (worker-side validator)
 *    2. Append (no replace) so multiple presses build up to MAX_IMAGES
 *    3. 50ms-deferred focus on the supplied input ref
 *    4. Optional `onAttach` hook lets the compact surface flip its
 *       ask drawer open. */

import { useEffect, useRef, type RefObject } from "react";
import { useStealthLock } from "@/hooks/useStealthLock";
import { isVisionScreenshotDataUrl } from "@/lib/vision-screenshot";

interface UseAskScreenshotBridgeArgs {
  enabled?: boolean;
  appendImage: (dataUrl: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** Fired AFTER the image has been appended. Used by the compact
   *  surface to open the Ask drawer; QuestionAssistant doesn't need
   *  this so it's optional. */
  onAttach?: () => void;
}

export function useAskScreenshotBridge({
  enabled = true,
  appendImage,
  inputRef,
  onAttach,
}: UseAskScreenshotBridgeArgs) {
  const callbacksRef = useRef({ appendImage, onAttach });
  callbacksRef.current = { appendImage, onAttach };
  const { isStealthRef } = useStealthLock();

  useEffect(() => {
    if (!enabled) return;
    let focusTimer: number | null = null;
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (!isVisionScreenshotDataUrl(detail)) {
        return;
      }
      callbacksRef.current.appendImage(detail.trim());
      callbacksRef.current.onAttach?.();
      if (!isStealthRef.current) {
        if (focusTimer !== null) {
          window.clearTimeout(focusTimer);
        }
        focusTimer = window.setTimeout(() => {
          focusTimer = null;
          if (!isStealthRef.current) {
            inputRef.current?.focus();
          }
        }, 50);
      }
    };
    window.addEventListener("ask-ai:attach-screenshot", handler);
    return () => {
      window.removeEventListener("ask-ai:attach-screenshot", handler);
      if (focusTimer !== null) {
        window.clearTimeout(focusTimer);
      }
    };
  }, [enabled, inputRef, isStealthRef]);
}
