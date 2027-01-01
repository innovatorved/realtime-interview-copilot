import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act, useCallback, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  CopilotSessionContext,
  type CopilotSessionValue,
} from "@/components/CopilotSessionProvider";
import { SessionUndoToast } from "@/components/SessionUndoToast";
import { PageMain } from "@/components/shell/PageMain";
import { LiveAnnouncerProvider } from "@/components/ui/LiveAnnouncer";
import {
  createSessionSnapshot,
  createUndoRollbackManager,
  type PendingUndoRecord,
  SESSION_UNDO_WINDOW_MS,
} from "@/lib/interview-memory";

const GLOBAL_KEYS = [
  "window",
  "document",
  "HTMLElement",
  "HTMLIFrameElement",
  "Element",
  "Node",
  "Document",
  "EventTarget",
  "Event",
  "FocusEvent",
  "KeyboardEvent",
  "MouseEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

describe("SessionUndoToast accessibility", () => {
  let domWindow: Window;
  let savedGlobals: Map<string, PropertyDescriptor | undefined>;
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    savedGlobals = new Map();
    for (const key of GLOBAL_KEYS) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    domWindow = new Window({ url: "http://localhost/" });
    const assignGlobal = (key: string, value: unknown) => {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    };
    assignGlobal("window", domWindow);
    assignGlobal("document", domWindow.document);
    assignGlobal("HTMLElement", domWindow.HTMLElement);
    assignGlobal("HTMLIFrameElement", domWindow.HTMLIFrameElement);
    assignGlobal("Element", domWindow.Element);
    assignGlobal("Node", domWindow.Node);
    assignGlobal("Document", domWindow.Document);
    assignGlobal("EventTarget", domWindow.EventTarget);
    assignGlobal("Event", domWindow.Event);
    assignGlobal("FocusEvent", domWindow.FocusEvent);
    assignGlobal("KeyboardEvent", domWindow.KeyboardEvent);
    assignGlobal("MouseEvent", domWindow.MouseEvent);
    assignGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    const rawContainer = domWindow.document.createElement("div");
    domWindow.document.body.appendChild(rawContainer);
    container = rawContainer as unknown as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    domWindow.close();
    for (const key of GLOBAL_KEYS) {
      const desc = savedGlobals.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
  });

  const makeSnapshot = (id = "snap-1") => {
    const snap = createSessionSnapshot({
      id,
      segments: [
        {
          id: "s1",
          text: "Design a distributed rate limiter.",
          speaker: 0,
          startTime: 0,
          endTime: 2,
          isFinal: true,
          words: [],
          timestamp: "2026-01-01T00:00:00.000Z",
        },
      ],
      turns: [],
      askMessages: [],
      completion: "Use a sliding window counter in Redis.",
    });
    assert.ok(snap);
    return snap;
  };

  it("pauses on hover/focus, disables timeout via Keep open, preserves data-clickable, and produces zero per-second live-region mutations", async () => {
    let clock = 20_000;
    let scheduledFn: (() => void) | null = null;
    const manager = createUndoRollbackManager(
      () => clock,
      (fn) => {
        scheduledFn = fn;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      () => {
        scheduledFn = null;
      },
    );

    let triggerOpen!: () => void;
    function Harness() {
      const [pendingUndo, setPendingUndo] = useState<PendingUndoRecord | null>(
        null,
      );
      triggerOpen = () => {
        const rec = manager.schedule(makeSnapshot("snap-live"), {
          scope: "full",
          persistedToArchive: true,
          windowMs: SESSION_UNDO_WINDOW_MS,
          onExpire: () => setPendingUndo(null),
        });
        setPendingUndo(rec);
      };

      const undoLastReset = useCallback(async () => {
        const rec = manager.undo();
        setPendingUndo(null);
        return Boolean(rec);
      }, []);
      const dismissUndo = useCallback(() => {
        manager.dismiss();
        setPendingUndo(null);
      }, []);
      const pauseUndo = useCallback(() => {
        setPendingUndo(manager.pause());
      }, []);
      const resumeUndo = useCallback(() => {
        setPendingUndo(manager.resume());
      }, []);
      const extendUndo = useCallback((ms?: number) => {
        setPendingUndo(manager.extend(ms));
      }, []);
      const disableUndoTimeout = useCallback(() => {
        setPendingUndo(manager.disableTimeout());
      }, []);

      const ctxValue = useMemo(
        () =>
          ({
            pendingUndo,
            undoLastReset,
            dismissUndo,
            pauseUndo,
            resumeUndo,
            extendUndo,
            disableUndoTimeout,
          }) as unknown as CopilotSessionValue,
        [
          pendingUndo,
          undoLastReset,
          dismissUndo,
          pauseUndo,
          resumeUndo,
          extendUndo,
          disableUndoTimeout,
        ],
      );

      return (
        <LiveAnnouncerProvider>
          <CopilotSessionContext.Provider value={ctxValue}>
            <PageMain>
              <button type="button" data-testid="opener">
                Archive
              </button>
            </PageMain>
            <SessionUndoToast />
          </CopilotSessionContext.Provider>
        </LiveAnnouncerProvider>
      );
    }

    act(() => {
      root?.render(<Harness />);
    });

    act(() => {
      triggerOpen();
    });

    const toast = container.querySelector(
      '[data-testid="session-undo-toast"]',
    ) as HTMLElement;
    assert.ok(toast);
    // Preserve click-through marker for compact mode (#130).
    assert.equal(toast.hasAttribute("data-clickable"), true);
    // Container must NOT be a live region itself.
    assert.equal(toast.getAttribute("aria-live"), null);
    assert.notEqual(toast.getAttribute("role"), "status");

    // Wait for LiveAnnouncerProvider's 20ms reannounce delay.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    const politeRegion = container.querySelector(
      '[data-live-announcer="polite"]',
    ) as HTMLElement;
    assert.ok(politeRegion);
    assert.equal(
      politeRegion.textContent,
      "Session archived to Notes. Undo available.",
    );

    // Wait while toast ticks -> polite live region must NOT mutate per second.
    let liveMutations = 0;
    const observer = new domWindow.MutationObserver(() => {
      liveMutations++;
    });
    observer.observe(politeRegion as unknown as InstanceType<Window["Node"]>, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
    observer.disconnect();
    assert.equal(liveMutations, 0);

    // Focus Undo button -> pauses countdown timer
    const undoBtn = Array.from(toast.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Undo"),
    ) as HTMLButtonElement;
    assert.ok(undoBtn);
    clock += 2_000;
    act(() => {
      undoBtn.focus();
      undoBtn.dispatchEvent(
        new domWindow.FocusEvent("focusin", {
          bubbles: true,
        }) as unknown as Event,
      );
    });
    assert.equal(scheduledFn, null);
    assert.match(undoBtn.textContent ?? "", /paused/i);

    // Activate "Keep open" -> disables timeout completely and moves focus to Undo button
    const keepOpenBtn = Array.from(toast.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Keep open"),
    ) as HTMLButtonElement;
    assert.ok(keepOpenBtn);
    act(() => {
      keepOpenBtn.focus();
      keepOpenBtn.click();
    });
    assert.equal(scheduledFn, null);
    assert.equal(
      Array.from(toast.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Keep open"),
      ),
      undefined,
    );
    assert.equal(domWindow.document.activeElement, undoBtn as unknown);
    assert.equal(undoBtn.textContent?.trim(), "Undo");

    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.match(politeRegion.textContent ?? "", /disabled|stay open/i);

    // Click Undo -> restores session and announces once
    await act(async () => {
      undoBtn.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.equal(
      container.querySelector('[data-testid="session-undo-toast"]'),
      null,
    );
    assert.equal(politeRegion.textContent, "Session restored.");
  });

  it("restores focus to the previous element on Dismiss/Escape and falls back to #main-content when removed", () => {
    const manager = createUndoRollbackManager(
      () => 10_000,
      () => 1 as unknown as ReturnType<typeof setTimeout>,
      () => {},
    );

    let openToast!: (id: string) => void;
    let removePrevButton!: () => void;
    let forceExpire!: () => void;

    function Harness() {
      const [pendingUndo, setPendingUndo] = useState<PendingUndoRecord | null>(
        null,
      );
      const [showPrevBtn, setShowPrevBtn] = useState(true);

      openToast = (id: string) => {
        setPendingUndo(
          manager.schedule(makeSnapshot(id), {
            scope: "full",
            persistedToArchive: true,
          }),
        );
      };
      removePrevButton = () => setShowPrevBtn(false);
      forceExpire = () => {
        manager.dismiss();
        setPendingUndo(null);
      };

      const ctxValue = useMemo(
        () =>
          ({
            pendingUndo,
            undoLastReset: async () => {
              const rec = manager.undo();
              setPendingUndo(null);
              return Boolean(rec);
            },
            dismissUndo: () => {
              manager.dismiss();
              setPendingUndo(null);
            },
            pauseUndo: () => setPendingUndo(manager.pause()),
            resumeUndo: () => setPendingUndo(manager.resume()),
            extendUndo: (ms?: number) => setPendingUndo(manager.extend(ms)),
            disableUndoTimeout: () => setPendingUndo(manager.disableTimeout()),
          }) as unknown as CopilotSessionValue,
        [pendingUndo],
      );

      return (
        <LiveAnnouncerProvider>
          <CopilotSessionContext.Provider value={ctxValue}>
            <PageMain>
              {showPrevBtn && (
                <button type="button" data-testid="prev-focus">
                  Previous focus
                </button>
              )}
            </PageMain>
            <SessionUndoToast />
          </CopilotSessionContext.Provider>
        </LiveAnnouncerProvider>
      );
    }

    act(() => {
      root?.render(<Harness />);
    });

    // 1. Focus prev-focus -> open toast -> focus Dismiss -> click Dismiss -> restores prev-focus
    const prevBtn = container.querySelector(
      '[data-testid="prev-focus"]',
    ) as HTMLButtonElement;
    assert.ok(prevBtn);
    act(() => {
      prevBtn.focus();
      openToast("snap-focus-1");
    });

    const dismissBtn = container.querySelector(
      'button[aria-label="Dismiss notification"]',
    ) as HTMLButtonElement;
    assert.ok(dismissBtn);
    act(() => {
      dismissBtn.focus();
      dismissBtn.dispatchEvent(
        new domWindow.FocusEvent("focusin", {
          bubbles: true,
          relatedTarget: prevBtn as unknown as InstanceType<
            Window["EventTarget"]
          >,
        }) as unknown as Event,
      );
    });
    act(() => {
      dismissBtn.click();
    });
    assert.equal(domWindow.document.activeElement, prevBtn as unknown);

    // 2. Open again, focus inside, press Escape -> restores prev-focus
    act(() => {
      prevBtn.focus();
      openToast("snap-focus-esc");
    });
    const dismissBtnEsc = container.querySelector(
      'button[aria-label="Dismiss notification"]',
    ) as HTMLButtonElement;
    assert.ok(dismissBtnEsc);
    act(() => {
      dismissBtnEsc.focus();
      dismissBtnEsc.dispatchEvent(
        new domWindow.FocusEvent("focusin", {
          bubbles: true,
          relatedTarget: prevBtn as unknown as InstanceType<
            Window["EventTarget"]
          >,
        }) as unknown as Event,
      );
    });
    act(() => {
      domWindow.dispatchEvent(
        new domWindow.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    assert.equal(
      container.querySelector('[data-testid="session-undo-toast"]'),
      null,
    );
    assert.equal(domWindow.document.activeElement, prevBtn as unknown);

    // 3. Open again, focus inside, remove prevBtn from DOM, expire -> falls back to #main-content
    act(() => {
      prevBtn.focus();
      openToast("snap-focus-2");
    });
    const dismissBtn2 = container.querySelector(
      'button[aria-label="Dismiss notification"]',
    ) as HTMLButtonElement;
    assert.ok(dismissBtn2);
    act(() => {
      dismissBtn2.focus();
      dismissBtn2.dispatchEvent(
        new domWindow.FocusEvent("focusin", {
          bubbles: true,
          relatedTarget: prevBtn as unknown as InstanceType<
            Window["EventTarget"]
          >,
        }) as unknown as Event,
      );
      removePrevButton();
    });
    act(() => {
      forceExpire();
    });
    const mainEl = container.querySelector("#main-content");
    assert.ok(mainEl);
    assert.equal(domWindow.document.activeElement, mainEl as unknown);
  });
});
