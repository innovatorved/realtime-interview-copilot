import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppBackdropProvider } from "@/components/AppBackdropContext";
import {
  CopilotSessionProvider,
  useCopilotSession,
} from "@/components/CopilotSessionProvider";
import { SessionUndoToast } from "@/components/SessionUndoToast";
import { TranscriptionProvider } from "@/components/TranscriptionContext";

const originalGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  navigator: globalThis.navigator,
  HTMLElement: globalThis.HTMLElement,
  Element: globalThis.Element,
  Node: globalThis.Node,
  KeyboardEvent: globalThis.KeyboardEvent,
  MouseEvent: globalThis.MouseEvent,
  Event: globalThis.Event,
  localStorage: globalThis.localStorage,
  sessionStorage: globalThis.sessionStorage,
  DateNow: Date.now,
  reactActEnv: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
};

describe("SessionUndoToast", () => {
  let happyWindow: Window;
  let container: HTMLElement;
  let root: Root | null = null;
  let fakeNow: number;

  beforeEach(() => {
    fakeNow = 1_700_000_000_000;
    Date.now = () => fakeNow;

    happyWindow = new Window();
    Object.defineProperty(globalThis, "window", {
      value: happyWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: happyWindow.document,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: happyWindow.navigator,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "HTMLElement", {
      value: happyWindow.HTMLElement,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "Element", {
      value: happyWindow.Element,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "Node", {
      value: happyWindow.Node,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "KeyboardEvent", {
      value: happyWindow.KeyboardEvent,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "MouseEvent", {
      value: happyWindow.MouseEvent,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "Event", {
      value: happyWindow.Event,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: happyWindow.localStorage,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      value: happyWindow.sessionStorage,
      configurable: true,
      writable: true,
    });
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

    const el = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(el);
    container = el as unknown as HTMLElement;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    await happyWindow.happyDOM.close();
    Date.now = originalGlobals.DateNow;
    Object.defineProperty(globalThis, "window", {
      value: originalGlobals.window,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: originalGlobals.document,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: originalGlobals.navigator,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "HTMLElement", {
      value: originalGlobals.HTMLElement,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "Element", {
      value: originalGlobals.Element,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "Node", {
      value: originalGlobals.Node,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "KeyboardEvent", {
      value: originalGlobals.KeyboardEvent,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "MouseEvent", {
      value: originalGlobals.MouseEvent,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "Event", {
      value: originalGlobals.Event,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalGlobals.localStorage,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      value: originalGlobals.sessionStorage,
      configurable: true,
      writable: true,
    });
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
      originalGlobals.reactActEnv;
  });

  it("renders Undo (8s), 100% progress, and data-clickable on the first frame even minutes after mount", async () => {
    const sessionApiRef: {
      current: ReturnType<typeof useCopilotSession> | null;
    } = { current: null };

    function Harness() {
      sessionApiRef.current = useCopilotSession();
      return <SessionUndoToast />;
    }

    root = createRoot(container);
    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <CopilotSessionProvider>
              <Harness />
            </CopilotSessionProvider>
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    assert.equal(
      happyWindow.document.querySelector('[data-testid="session-undo-toast"]'),
      null,
    );

    // Seed some completion content so archiveActiveSession creates a snapshot.
    await act(async () => {
      sessionApiRef.current?.setCompletion("Sample answer");
    });

    // Advance clock by 5 minutes after initial mount before triggering reset.
    fakeNow += 5 * 60 * 1000;

    await act(async () => {
      await sessionApiRef.current?.archiveActiveSession({
        reason: "new-session",
        scope: "full",
      });
    });

    const toast = happyWindow.document.querySelector(
      '[data-testid="session-undo-toast"]',
    );
    assert.ok(toast, "expected session-undo-toast to render after reset");
    assert.equal(
      toast.hasAttribute("data-clickable"),
      true,
      "outer toast container must include data-clickable for compact mode click-through",
    );
    assert.match(
      toast.textContent ?? "",
      /Undo \(8s\)/,
      `expected first frame to show Undo (8s), got: ${toast.textContent}`,
    );

    const progressBar = toast.querySelector('div[aria-hidden="true"]');
    assert.ok(progressBar, "expected progress bar element");
    assert.equal(
      (progressBar as unknown as HTMLElement).style.width,
      "100%",
      "expected progress bar to start at 100%",
    );
  });

  it("restores the session on Undo click and dismisses on Escape", async () => {
    const sessionApiRef: {
      current: ReturnType<typeof useCopilotSession> | null;
    } = { current: null };

    function Harness() {
      sessionApiRef.current = useCopilotSession();
      return <SessionUndoToast />;
    }

    root = createRoot(container);
    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <CopilotSessionProvider>
              <Harness />
            </CopilotSessionProvider>
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    await act(async () => {
      sessionApiRef.current?.setCompletion("Answer to restore");
    });

    await act(async () => {
      await sessionApiRef.current?.archiveActiveSession({
        reason: "new-session",
        scope: "full",
      });
    });

    const undoButton = Array.from(
      happyWindow.document.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.includes("Undo ("));
    assert.ok(undoButton, "expected Undo button");

    await act(async () => {
      undoButton.click();
    });

    assert.equal(
      happyWindow.document.querySelector('[data-testid="session-undo-toast"]'),
      null,
      "toast should clear after clicking Undo",
    );
    assert.equal(
      sessionApiRef.current?.getCompletion(),
      "Answer to restore",
      "clicking Undo should restore the archived completion",
    );

    // Trigger another reset and verify Escape dismisses the toast.
    await act(async () => {
      await sessionApiRef.current?.archiveActiveSession({
        reason: "new-session",
        scope: "full",
      });
    });
    assert.ok(
      happyWindow.document.querySelector('[data-testid="session-undo-toast"]'),
      "toast should appear after second reset",
    );

    await act(async () => {
      happyWindow.dispatchEvent(
        new happyWindow.KeyboardEvent("keydown", { key: "Escape" }),
      );
    });

    assert.equal(
      happyWindow.document.querySelector('[data-testid="session-undo-toast"]'),
      null,
      "pressing Escape should dismiss the undo toast",
    );
  });
});
