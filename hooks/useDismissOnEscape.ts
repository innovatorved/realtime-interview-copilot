"use client";

import { useEffect, useRef } from "react";

export const OPEN_MODAL_SELECTOR = '[role="dialog"][aria-modal="true"]';

export function shouldDismissOverlayOnEscape(
  event: Pick<KeyboardEvent, "key" | "defaultPrevented">,
  doc: Pick<Document, "querySelector"> | null | undefined,
): boolean {
  if (event.key !== "Escape" || event.defaultPrevented) return false;
  if (doc?.querySelector(OPEN_MODAL_SELECTOR)) return false;
  return true;
}

/**
 * Dismisses a non-modal floating overlay when the user presses Escape,
 * without moving keyboard focus (`document.activeElement` stays unchanged).
 *
 * Precedence guardrails (WCAG 2.2 SC 2.4.11 Note 2):
 * - Ignored if another higher-priority Escape handler already called
 *   `event.preventDefault()` (e.g., Ask AI stop-streaming / mic-cancel or
 *   inline reset confirmation).
 * - Ignored while any modal dialog (`[role="dialog"][aria-modal="true"]`)
 *   is open in the DOM so Escape closes the modal instead of background toasts.
 */
export function useDismissOnEscape(enabled: boolean, onDismiss: () => void) {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!shouldDismissOverlayOnEscape(event, document)) return;
      onDismissRef.current();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled]);
}
