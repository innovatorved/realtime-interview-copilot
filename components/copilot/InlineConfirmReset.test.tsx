import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  INLINE_CONFIRM_AUTO_CANCEL_MS,
  InlineConfirmReset,
} from "@/components/copilot/InlineConfirmReset";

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

describe("InlineConfirmReset accessibility", () => {
  let domWindow: Window;
  let savedGlobals: Map<string, PropertyDescriptor | undefined>;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let origSetTimeout: typeof globalThis.setTimeout;
  let origClearTimeout: typeof globalThis.clearTimeout;
  let scheduledTimeouts: Map<number, { fn: () => void; ms: number }>;
  let nextTimeoutId: number;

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

    origSetTimeout = globalThis.setTimeout;
    origClearTimeout = globalThis.clearTimeout;
    scheduledTimeouts = new Map();
    nextTimeoutId = 1;

    const fakeSetTimeout = ((fn: () => void, ms?: number) => {
      const id = nextTimeoutId++;
      scheduledTimeouts.set(id, { fn, ms: ms ?? 0 });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof globalThis.setTimeout;
    const fakeClearTimeout = ((id: ReturnType<typeof setTimeout>) => {
      scheduledTimeouts.delete(id as unknown as number);
    }) as typeof globalThis.clearTimeout;

    globalThis.setTimeout = fakeSetTimeout;
    globalThis.clearTimeout = fakeClearTimeout;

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
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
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

  const findButtonByText = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes(text),
    ) as HTMLButtonElement | undefined;

  it("pauses auto-cancel while focused or hovered in default and compact sizes", () => {
    for (const size of ["default", "compact"] as const) {
      scheduledTimeouts.clear();
      act(() => {
        root?.render(
          <InlineConfirmReset key={size} size={size} onConfirm={() => {}} />,
        );
      });

      const trigger = findButtonByText("New");
      assert.ok(trigger, `expected New trigger button in ${size} mode`);

      act(() => {
        trigger.click();
      });

      const group = container.querySelector('[role="group"]') as HTMLElement;
      assert.ok(group, `expected confirmation group in ${size} mode`);
      // Focusing group on open pauses the timer (no active auto-cancel timeout).
      assert.equal(domWindow.document.activeElement, group as unknown);
      assert.equal(scheduledTimeouts.size, 0);

      // Hovering inside also keeps it paused.
      act(() => {
        group.dispatchEvent(
          new domWindow.MouseEvent("mouseover", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      assert.equal(scheduledTimeouts.size, 0);
    }
  });

  it("restores focus to the New trigger button on Cancel and Escape instead of document.body", () => {
    act(() => {
      root?.render(<InlineConfirmReset size="default" onConfirm={() => {}} />);
    });

    // 1. Cancel button restores focus to New trigger.
    act(() => {
      findButtonByText("New")?.click();
    });
    const cancelBtn = findButtonByText("Cancel");
    assert.ok(cancelBtn);
    act(() => {
      cancelBtn.focus();
      cancelBtn.click();
    });
    const restoredTrigger = findButtonByText("New");
    assert.ok(restoredTrigger);
    assert.equal(domWindow.document.activeElement, restoredTrigger as unknown);

    // 2. Escape restores focus to New trigger.
    act(() => {
      restoredTrigger.click();
    });
    assert.ok(container.querySelector('[role="group"]'));
    act(() => {
      domWindow.dispatchEvent(
        new domWindow.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const restoredAfterEscape = findButtonByText("New");
    assert.ok(restoredAfterEscape);
    assert.equal(
      domWindow.document.activeElement,
      restoredAfterEscape as unknown,
    );
  });

  it("restores focus to the New trigger button when an unfocused confirmation times out", () => {
    // Prevent initial auto-focus on the group to simulate an unfocused active confirmation.
    const origFocus = domWindow.HTMLElement.prototype.focus;
    let suppressGroupFocus = true;
    domWindow.HTMLElement.prototype.focus = function (this: HTMLElement) {
      if (suppressGroupFocus && this.getAttribute("role") === "group") {
        return;
      }
      return origFocus.call(this);
    };

    try {
      act(() => {
        root?.render(
          <InlineConfirmReset size="compact" onConfirm={() => {}} />,
        );
      });

      act(() => {
        findButtonByText("New")?.click();
      });
      assert.ok(container.querySelector('[role="group"]'));
      assert.equal(scheduledTimeouts.size, 1);
      const pending = Array.from(scheduledTimeouts.values())[0];
      assert.equal(pending.ms, INLINE_CONFIRM_AUTO_CANCEL_MS);

      suppressGroupFocus = false;
      act(() => {
        pending.fn();
      });

      const trigger = findButtonByText("New");
      assert.ok(trigger);
      assert.equal(domWindow.document.activeElement, trigger as unknown);
    } finally {
      domWindow.HTMLElement.prototype.focus = origFocus;
    }
  });

  it("cancels confirmation without stealing focus when tabbing out via onBlur", () => {
    act(() => {
      root?.render(
        <div>
          <InlineConfirmReset size="default" onConfirm={() => {}} />
          <button type="button" data-testid="next-control">
            Next control
          </button>
        </div>,
      );
    });

    const nextControl = container.querySelector(
      '[data-testid="next-control"]',
    ) as HTMLButtonElement;
    assert.ok(nextControl);

    act(() => {
      findButtonByText("New")?.click();
    });
    const cancelBtn = findButtonByText("Cancel");
    assert.ok(cancelBtn);
    act(() => {
      cancelBtn.focus();
    });

    // Simulate Tab moving focus to nextControl.
    act(() => {
      nextControl.focus();
      cancelBtn.dispatchEvent(
        new domWindow.FocusEvent("focusout", {
          bubbles: true,
          relatedTarget: nextControl as unknown as InstanceType<
            Window["EventTarget"]
          >,
        }) as unknown as Event,
      );
    });

    // Confirmation closed, and focus stayed on nextControl (not pulled back to New).
    assert.equal(container.querySelector('[role="group"]'), null);
    assert.equal(domWindow.document.activeElement, nextControl as unknown);
  });
});
