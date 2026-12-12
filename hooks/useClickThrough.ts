"use client";

/** Compact-mode click-through tracking.
 *
 *  The compact window is mostly transparent and acts as an overlay
 *  above whatever the user is doing (Zoom, Slack, an interview tab,
 *  etc.). Without this hook, the entire window — including the empty
 *  space below the navbar — would greedily capture clicks, blocking
 *  the app behind.
 *
 *  Strategy: tell Electron to ignore mouse events globally on the
 *  window (`setIgnoreMouseEvents(true, { forward: true })`), then track
 *  the cursor in the renderer. When the cursor is over an interactive
 *  region (anything marked `data-clickable`, plus standard form
 *  controls, links and buttons), we flip back to non-ignored so clicks
 *  land. When it leaves that region, clicks pass through to whatever
 *  is behind. `forward: true` is what keeps mousemove events flowing
 *  into the renderer even while ignored, which is what makes the
 *  tracking work at all.
 *
 *  On Windows the window starts non-ignored so the first click/hold/drag
 *  always lands; ignore is enabled only after mousemove confirms the
 *  cursor is over a transparent non-interactive area. */

import { useEffect } from "react";

const CHROME_SELECTOR = ".titlebar-chrome, .app-toolbar, [data-window-chrome]";

const INTERACTIVE_SELECTOR = [
  CHROME_SELECTOR,
  "[data-clickable]",
  "button",
  "input",
  "textarea",
  "select",
  "a",
  "label",
  '[role="button"]',
  '[role="textbox"]',
  '[role="option"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="dialog"]',
  '[role="tab"]',
  '[role="tabpanel"]',
  '[contenteditable="true"]',
  "[data-radix-popper-content-wrapper]",
].join(", ");

function isInteractiveAt(clientX: number, clientY: number): boolean {
  const target = document.elementFromPoint(clientX, clientY);
  if (!(target instanceof Element)) {
    return false;
  }
  return !!target.closest(INTERACTIVE_SELECTOR);
}

export function useClickThrough(
  compactMode: boolean,
  isElectron: boolean,
) {
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!compactMode || !isElectron) return;
    const api = window.electronAPI;
    if (!api?.windowSetIgnoreMouseEvents) return;

    const isWin32 = api.platform === "win32";

    let lastIgnore: boolean | null = null;
    let globalClickThroughLocked = false;
    let activePointers = 0;
    let hasPointer = false;
    let lastX = 0;
    let lastY = 0;
    let moveRafId: number | null = null;
    let pendingMoveX = 0;
    let pendingMoveY = 0;

    const setIgnore = (ignore: boolean) => {
      if (globalClickThroughLocked) return;
      if (lastIgnore === ignore) return;
      lastIgnore = ignore;
      api
        .windowSetIgnoreMouseEvents?.(ignore, { forward: true })
        ?.catch(() => {});
    };

    const syncFromPoint = (clientX: number, clientY: number) => {
      hasPointer = true;
      lastX = clientX;
      lastY = clientY;
      if (globalClickThroughLocked) return;
      const interactive = isInteractiveAt(clientX, clientY);
      setIgnore(!interactive);
    };

    const resyncLastPoint = () => {
      if (!hasPointer || globalClickThroughLocked) return;
      syncFromPoint(lastX, lastY);
    };

    // Windows: start clickable so first click/hold/drag works. macOS/Linux:
    // start click-through; forward mousemove flips ignore off over chrome.
    void api.windowIsClickThrough?.().then((locked) => {
      globalClickThroughLocked = Boolean(locked);
      if (!globalClickThroughLocked) {
        setIgnore(!isWin32);
      }
    });
    if (!api.windowIsClickThrough) {
      setIgnore(!isWin32);
    }

    const onMove = (e: MouseEvent) => {
      if (activePointers > 0 && e.buttons === 0) {
        activePointers = 0;
      }
      if (activePointers > 0) return;
      pendingMoveX = e.clientX;
      pendingMoveY = e.clientY;
      if (moveRafId === null) {
        moveRafId = requestAnimationFrame(() => {
          moveRafId = null;
          if (activePointers === 0) {
            syncFromPoint(pendingMoveX, pendingMoveY);
          }
        });
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      activePointers++;
      syncFromPoint(e.clientX, e.clientY);
    };

    const onPointerUp = (e: PointerEvent) => {
      activePointers = Math.max(0, activePointers - 1);
      hasPointer = true;
      lastX = e.clientX;
      lastY = e.clientY;
      if (activePointers === 0) {
        syncFromPoint(e.clientX, e.clientY);
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      activePointers = Math.max(0, activePointers - 1);
      if (activePointers === 0) {
        syncFromPoint(e.clientX, e.clientY);
      }
    };

    const onWindowBlur = () => {
      activePointers = 0;
    };

    const onWindowFocus = () => {
      activePointers = 0;
      resyncLastPoint();
    };

    const onPointerEnter = (e: PointerEvent) => {
      if (e.buttons === 0) activePointers = 0;
      syncFromPoint(e.clientX, e.clientY);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("pointerenter", onPointerEnter);

    const unsubscribeOsFocus = api.onWindowFocus?.(() => {
      activePointers = 0;
      resyncLastPoint();
    });

    const unsubscribeClickThrough = api.onWindowClickThroughChanged?.(
      (locked) => {
        globalClickThroughLocked = locked;
        if (!locked) {
          lastIgnore = null;
          if (hasPointer) {
            syncFromPoint(lastX, lastY);
          } else {
            setIgnore(!isWin32);
          }
        }
      },
    );

    return () => {
      if (moveRafId !== null) cancelAnimationFrame(moveRafId);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("pointerenter", onPointerEnter);
      unsubscribeOsFocus?.();
      unsubscribeClickThrough?.();
      if (!globalClickThroughLocked) {
        api.windowSetIgnoreMouseEvents?.(false)?.catch(() => {});
      }
    };
  }, [compactMode, isElectron]);
}
