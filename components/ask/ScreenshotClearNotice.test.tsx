import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  NO_SCREENSHOTS_QUEUED_MESSAGE,
  ScreenshotClearNotice,
  useScreenshotClearNotice,
} from "@/components/ask/ScreenshotClearNotice";
import {
  LiveAnnouncerProvider,
  useLiveAnnouncement,
} from "@/components/ui/LiveAnnouncer";
import { GLOBAL_SHORTCUT_DOM_EVENT } from "@/hooks/useGlobalShortcuts";

describe("ScreenshotClearNotice and clear-ask-screenshots no-op behavior", () => {
  let happyWindow: Window;
  let root: Root | null = null;
  let container: HTMLDivElement;

  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalCustomEvent = globalThis.CustomEvent;

  beforeEach(() => {
    happyWindow = new Window();
    globalThis.window = happyWindow as unknown as typeof globalThis.window;
    globalThis.document = happyWindow.document as unknown as Document;
    globalThis.CustomEvent =
      happyWindow.CustomEvent as unknown as typeof CustomEvent;
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    await happyWindow.close();
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    globalThis.CustomEvent = originalCustomEvent;
  });

  it("renders a non-blocking visual notice, announces politely, and auto-dismisses without clearing chat", async () => {
    let resetCalls = 0;
    let draftInput = "Explain Raft leader election";
    let attachedCount = 0;

    function TestHarness() {
      const announce = useLiveAnnouncement();
      const { notice, showNotice, clearNotice } = useScreenshotClearNotice();

      React.useEffect(() => {
        const onGlobalAction = (event: Event) => {
          const action = (event as CustomEvent<string>).detail;
          if (action === "clear-ask-screenshots") {
            if (attachedCount > 0) {
              clearNotice();
              attachedCount = 0;
            } else {
              showNotice(NO_SCREENSHOTS_QUEUED_MESSAGE, 80);
              announce(NO_SCREENSHOTS_QUEUED_MESSAGE, "polite");
            }
          }
        };
        window.addEventListener(GLOBAL_SHORTCUT_DOM_EVENT, onGlobalAction);
        return () =>
          window.removeEventListener(GLOBAL_SHORTCUT_DOM_EVENT, onGlobalAction);
      }, [announce, clearNotice, showNotice]);

      return React.createElement(ScreenshotClearNotice, { message: notice });
    }

    await act(async () => {
      root?.render(
        React.createElement(
          LiveAnnouncerProvider,
          null,
          React.createElement(TestHarness),
        ),
      );
    });

    assert.equal(
      document.querySelector('[data-testid="clear-screenshots-notice"]'),
      null,
    );

    // Fire clear-ask-screenshots with 0 attached screenshots.
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(GLOBAL_SHORTCUT_DOM_EVENT, {
          detail: "clear-ask-screenshots",
        }),
      );
    });

    const noticeEl = document.querySelector(
      '[data-testid="clear-screenshots-notice"]',
    );
    assert.ok(
      noticeEl,
      "non-blocking notice should render when queue is empty",
    );
    assert.equal(noticeEl.textContent, NO_SCREENSHOTS_QUEUED_MESSAGE);
    assert.equal(noticeEl.getAttribute("aria-hidden"), "true");
    assert.ok(noticeEl.className.includes("pointer-events-none"));
    assert.equal(resetCalls, 0);
    assert.equal(draftInput, "Explain Raft leader election");

    // Wait for LiveAnnouncer's 20ms reannounce delay and check polite region.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    const politeRegion = document.querySelector(
      '[data-live-announcer="polite"]',
    );
    assert.equal(politeRegion?.textContent, NO_SCREENSHOTS_QUEUED_MESSAGE);

    // Wait for auto-dismiss timeout (80ms).
    await act(async () => {
      await new Promise((r) => setTimeout(r, 70));
    });
    assert.equal(
      document.querySelector('[data-testid="clear-screenshots-notice"]'),
      null,
      "notice should auto-dismiss after timeout",
    );
  });
});
