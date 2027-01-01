import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  type PausableTimerResult,
  usePausableTimer,
} from "@/hooks/usePausableTimer";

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
  "MouseEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

describe("usePausableTimer", () => {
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

  it("pauses on hover/focus, resumes with remaining time, supports extend and disableTimeout, and cleans up on unmount", () => {
    let clock = 1_000;
    let nextId = 1;
    const activeTimeouts = new Map<number, { fn: () => void; ms: number }>();
    let expiredCount = 0;
    let latest: PausableTimerResult | null = null;

    function Harness({ active }: { active: boolean }) {
      const timer = usePausableTimer({
        active,
        durationMs: 5_000,
        onExpire: () => {
          expiredCount++;
        },
        now: () => clock,
        scheduleTimeout: (fn, ms) => {
          const id = nextId++;
          activeTimeouts.set(id, { fn, ms });
          return id as unknown as ReturnType<typeof setTimeout>;
        },
        cancelTimeout: (id) => {
          activeTimeouts.delete(id as unknown as number);
        },
      });
      latest = timer;
      return (
        <div
          data-testid="timer-box"
          tabIndex={-1}
          onMouseEnter={timer.pauseHandlers.onMouseEnter}
          onMouseLeave={timer.pauseHandlers.onMouseLeave}
          onFocus={timer.pauseHandlers.onFocus}
          onBlur={timer.pauseHandlers.onBlur}
        >
          <button type="button">Action</button>
        </div>
      );
    }

    act(() => {
      root?.render(<Harness active={true} />);
    });

    assert.equal(activeTimeouts.size, 1);
    assert.equal(Array.from(activeTimeouts.values())[0].ms, 5_000);
    assert.equal(latest!.isPaused, false);

    // Advance 2s and hover -> pauses with 3s remaining
    clock += 2_000;
    act(() => {
      latest!.pauseHandlers.onMouseEnter();
    });
    assert.equal(latest!.isPaused, true);
    assert.equal(latest!.remainingMs, 3_000);
    assert.equal(activeTimeouts.size, 0);

    // Also focus inside -> leaving hover while still focused keeps paused
    act(() => {
      latest!.pauseHandlers.onFocus();
    });
    act(() => {
      latest!.pauseHandlers.onMouseLeave();
    });
    assert.equal(latest!.isPaused, true);
    assert.equal(activeTimeouts.size, 0);

    // Blur outside -> resumes with 3s remaining
    const box = container.querySelector(
      '[data-testid="timer-box"]',
    ) as unknown as HTMLElement;
    const rawOutside = domWindow.document.createElement("button");
    domWindow.document.body.appendChild(rawOutside);
    const outside = rawOutside as unknown as HTMLElement;
    act(() => {
      latest!.pauseHandlers.onBlur({
        currentTarget: box,
        relatedTarget: outside,
      } as unknown as React.FocusEvent<HTMLElement>);
    });
    assert.equal(latest!.isPaused, false);
    assert.equal(activeTimeouts.size, 1);
    assert.equal(Array.from(activeTimeouts.values())[0].ms, 3_000);

    // Extend by default (10x = 50s) -> 53s scheduled
    act(() => {
      latest!.extend();
    });
    assert.equal(activeTimeouts.size, 1);
    assert.equal(Array.from(activeTimeouts.values())[0].ms, 53_000);

    // Disable timeout -> clears timeout and sets remainingMs to Infinity
    act(() => {
      latest!.disableTimeout();
    });
    assert.equal(latest!.isTimeoutDisabled, true);
    assert.equal(latest!.remainingMs, Number.POSITIVE_INFINITY);
    assert.equal(activeTimeouts.size, 0);

    // Reset and let timeout expire
    act(() => {
      latest!.reset(4_000);
    });
    assert.equal(latest!.isTimeoutDisabled, false);
    assert.equal(activeTimeouts.size, 1);
    const pending = Array.from(activeTimeouts.values())[0];
    assert.equal(pending.ms, 4_000);
    act(() => {
      pending.fn();
    });
    assert.equal(expiredCount, 1);

    // Re-arm and unmount -> clears timeout
    act(() => {
      latest!.reset(5_000);
    });
    assert.equal(activeTimeouts.size, 1);
    act(() => {
      root?.unmount();
    });
    root = null;
    assert.equal(activeTimeouts.size, 0);
  });
});
