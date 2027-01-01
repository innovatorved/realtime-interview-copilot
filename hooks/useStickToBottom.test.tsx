import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useStickToBottom } from "./useStickToBottom";

let happyWindow: Window;
let root: Root | null = null;
let host: ReturnType<Window["document"]["createElement"]> | null = null;

function setScrollMetrics(
  el: HTMLDivElement,
  metrics: { scrollTop: number; scrollHeight: number; clientHeight: number },
) {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    value: metrics.scrollHeight,
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    value: metrics.clientHeight,
  });
  el.scrollTop = metrics.scrollTop;
}

describe("useStickToBottom", () => {
  beforeEach(() => {
    happyWindow = new Window();
    (globalThis as Record<string, unknown>).window = happyWindow;
    (globalThis as Record<string, unknown>).document = happyWindow.document;
    (globalThis as Record<string, unknown>).HTMLElement =
      happyWindow.HTMLElement;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    host = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(host);
    root = createRoot(host as unknown as HTMLElement);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    happyWindow.close();
  });

  it("pauses auto-scroll when scrolled up and jumps back to latest on click", () => {
    const stateRef: { current: ReturnType<typeof useStickToBottom> | null } = {
      current: null,
    };

    function Harness({
      trigger,
      threshold,
      minOverflow,
    }: {
      trigger: string;
      threshold?: number;
      minOverflow?: number;
    }) {
      const stick = useStickToBottom(trigger, threshold, minOverflow);
      stateRef.current = stick;
      return React.createElement(
        "div",
        null,
        React.createElement("div", {
          ref: stick.ref,
          onScroll: stick.handleScroll,
          "data-testid": "scroller",
        }),
        stick.showLatest
          ? React.createElement(
              "button",
              { type: "button", onClick: stick.scrollToLatest },
              "Latest ↓",
            )
          : null,
      );
    }

    act(() => {
      root?.render(React.createElement(Harness, { trigger: "chunk-1" }));
    });

    const el = stateRef.current?.ref.current;
    assert.ok(el, "scroll container ref must be attached");

    let scrollToCalls = 0;
    el.scrollTo = ((opts?: ScrollToOptions | number) => {
      scrollToCalls += 1;
      if (typeof opts === "object" && opts && typeof opts.top === "number") {
        el.scrollTop = opts.top;
      }
    }) as typeof el.scrollTo;

    // Initial streaming while pinned to bottom keeps scrolling to bottom.
    setScrollMetrics(el, {
      scrollTop: 0,
      scrollHeight: 400,
      clientHeight: 200,
    });
    act(() => {
      root?.render(React.createElement(Harness, { trigger: "chunk-2" }));
    });
    assert.equal(el.scrollTop, 400);
    assert.equal(stateRef.current?.showLatest, false);

    // User scrolls up away from the bottom.
    setScrollMetrics(el, {
      scrollTop: 80,
      scrollHeight: 400,
      clientHeight: 200,
    });
    act(() => {
      stateRef.current?.handleScroll();
    });
    assert.equal(stateRef.current?.stickToBottomRef.current, false);
    assert.equal(stateRef.current?.showLatest, true);

    // Subsequent streaming chunks do NOT pull scrollTop back down.
    setScrollMetrics(el, {
      scrollTop: 80,
      scrollHeight: 520,
      clientHeight: 200,
    });
    act(() => {
      root?.render(React.createElement(Harness, { trigger: "chunk-3" }));
    });
    assert.equal(el.scrollTop, 80);
    assert.equal(stateRef.current?.showLatest, true);

    // Clicking "Latest ↓" jumps to bottom, hides pill, and re-enables auto-scroll.
    act(() => {
      stateRef.current?.scrollToLatest();
    });
    assert.equal(scrollToCalls, 1);
    assert.equal(el.scrollTop, 520);
    assert.equal(stateRef.current?.stickToBottomRef.current, true);
    assert.equal(stateRef.current?.showLatest, false);

    setScrollMetrics(el, {
      scrollTop: 520,
      scrollHeight: 600,
      clientHeight: 200,
    });
    act(() => {
      root?.render(React.createElement(Harness, { trigger: "chunk-4" }));
    });
    assert.equal(el.scrollTop, 600);
  });

  it("supports compact ticker thresholds for short scroll containers", () => {
    const stateRef: { current: ReturnType<typeof useStickToBottom> | null } = {
      current: null,
    };

    function TickerHarness({ trigger }: { trigger: string }) {
      const stick = useStickToBottom(trigger, 12, 16);
      stateRef.current = stick;
      return React.createElement("div", {
        ref: stick.ref,
        onScroll: stick.handleScroll,
      });
    }

    act(() => {
      root?.render(React.createElement(TickerHarness, { trigger: "seg-1" }));
    });

    const el = stateRef.current?.ref.current;
    assert.ok(el);

    setScrollMetrics(el, { scrollTop: 0, scrollHeight: 84, clientHeight: 44 });
    act(() => {
      stateRef.current?.handleScroll();
    });
    assert.equal(stateRef.current?.stickToBottomRef.current, false);
    assert.equal(stateRef.current?.showLatest, true);
  });
});
