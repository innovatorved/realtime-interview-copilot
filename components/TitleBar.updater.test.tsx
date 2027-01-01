import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UpdaterStatusPayload } from "@/electron";

const { mock } = (await import("bun:test" as string)) as {
  mock: {
    module: (specifier: string, factory: () => Record<string, unknown>) => void;
  };
};

mock.module("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: {
        user: {
          id: "user-1",
          name: "Test User",
          email: "test@example.com",
          isApproved: true,
        },
      },
    }),
  },
  signOutAndTrack: async () => {},
  getStoredSessionToken: () => "test-token",
  clearStoredSessionToken: () => {},
  asAppSessionUser: (user: unknown) =>
    user && typeof user === "object" ? user : undefined,
  isApprovedSessionUser: (user: unknown) => {
    if (!user || typeof user !== "object") return false;
    const u = user as { id?: string; isApproved?: boolean; isBanned?: boolean };
    return Boolean(u.id && !u.isBanned && u.isApproved === true);
  },
}));

const { AppBackdropProvider } = await import("@/components/AppBackdropContext");
const { InterviewContextProvider } = await import(
  "@/components/InterviewContextProvider"
);
const { BottomRightOverlayProvider } = await import(
  "@/components/shell/BottomRightOverlayStack"
);
const { TabProvider } = await import("@/components/TabContext");
const { default: TitleBar } = await import("@/components/TitleBar");

describe("TitleBar updater banner and compact mode", () => {
  let happyWin: Window;
  let container: HTMLDivElement;
  let root: Root;
  let updaterListeners: Array<(status: UpdaterStatusPayload) => void>;
  let updaterInstallCalls: number;
  let initialStatus: UpdaterStatusPayload;

  const savedGlobals = new Map<string, unknown>();

  function setGlobal(key: string, value: unknown) {
    if (!savedGlobals.has(key)) {
      savedGlobals.set(key, (globalThis as Record<string, unknown>)[key]);
    }
    (globalThis as Record<string, unknown>)[key] = value;
  }

  function restoreGlobals() {
    for (const [key, value] of savedGlobals.entries()) {
      if (value === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        (globalThis as Record<string, unknown>)[key] = value;
      }
    }
    savedGlobals.clear();
  }

  async function mountTitleBar(opts?: {
    initialUpdaterStatus?: UpdaterStatusPayload;
    compactMode?: boolean;
  }) {
    initialStatus = opts?.initialUpdaterStatus ?? { type: "idle" };
    if (opts?.compactMode) {
      happyWin.localStorage.setItem("interview-copilot-compact-mode", "1");
    } else {
      happyWin.localStorage.removeItem("interview-copilot-compact-mode");
    }

    (happyWin as unknown as Record<string, unknown>).electronAPI = {
      platform: "linux",
      windowIsAlwaysOnTop: async () => true,
      windowIsMaximized: async () => false,
      windowIsStealth: async () => false,
      windowMinimize: async () => {},
      windowMaximize: async () => false,
      windowClose: async () => {},
      windowAlwaysOnTop: async () => {},
      windowSetFocusable: async () => {},
      onWindowStealthChanged: () => () => {},
      updaterGetStatus: async () => initialStatus,
      onUpdaterStatus: (cb: (status: UpdaterStatusPayload) => void) => {
        updaterListeners.push(cb);
        return () => {
          updaterListeners = updaterListeners.filter((fn) => fn !== cb);
        };
      },
      updaterInstall: async () => {
        updaterInstallCalls += 1;
      },
      appRelaunch: async () => {},
    };

    const containerEl = happyWin.document.createElement("div");
    happyWin.document.body.appendChild(containerEl);
    container = containerEl as unknown as HTMLDivElement;

    await act(async () => {
      root = createRoot(container);
      root.render(
        React.createElement(
          AppBackdropProvider,
          null,
          React.createElement(
            TabProvider,
            null,
            React.createElement(
              InterviewContextProvider,
              null,
              React.createElement(
                BottomRightOverlayProvider,
                null,
                React.createElement(TitleBar),
              ),
            ),
          ),
        ),
      );
    });
    // Flush microtasks for updaterGetStatus() hydration.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    // TabContext always launches in full mode; enter compact mode explicitly when requested.
    if (opts?.compactMode) {
      const enterCompactBtn = Array.from(
        happyWin.document.querySelectorAll("button"),
      ).find(
        (btn) =>
          btn.getAttribute("aria-label") === "Enter compact mode" ||
          btn.getAttribute("title")?.includes("Enter compact mode"),
      );
      assert.ok(enterCompactBtn, "expected Enter compact mode button");
      await act(async () => {
        enterCompactBtn.click();
      });
    }
  }

  beforeEach(() => {
    updaterListeners = [];
    updaterInstallCalls = 0;
    happyWin = new Window();
    setGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    setGlobal("window", happyWin);
    setGlobal("document", happyWin.document);
    setGlobal("navigator", happyWin.navigator);
    setGlobal("HTMLElement", happyWin.HTMLElement);
    setGlobal("HTMLIFrameElement", happyWin.HTMLIFrameElement);
    setGlobal("Node", happyWin.Node);
    setGlobal("localStorage", happyWin.localStorage);
    setGlobal("CustomEvent", happyWin.CustomEvent);
    setGlobal("ResizeObserver", undefined);
    setGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
  });

  afterEach(async () => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
    await happyWin.happyDOM.abort();
    happyWin.close();
    restoreGlobals();
  });

  it("hydrates the non-modal update toast on mount when status is already downloaded", async () => {
    await mountTitleBar({
      initialUpdaterStatus: { type: "downloaded", version: "0.32.0" },
    });

    const toast = happyWin.document.querySelector('[role="status"]');
    assert.ok(toast, "expected non-modal update toast to be rendered");
    assert.match(
      toast.textContent ?? "",
      /Update v0\.32\.0 is ready — restart to install\./,
    );

    const restartBtn = Array.from(toast.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Restart",
    );
    assert.ok(restartBtn, "expected Restart button inside update toast");

    await act(async () => {
      restartBtn.click();
    });

    assert.equal(updaterInstallCalls, 1);
    assert.equal(happyWin.document.querySelector('[role="status"]'), null);
  });

  it("hides toast in compact mode, updates Settings accessibility attributes, and reveals toast when exiting compact mode", async () => {
    await mountTitleBar({
      initialUpdaterStatus: { type: "idle" },
      compactMode: true,
    });

    const settingsBtnBefore = happyWin.document.querySelector(
      'button[aria-label^="Open Settings"]',
    );
    assert.ok(settingsBtnBefore);
    assert.equal(
      settingsBtnBefore.getAttribute("title"),
      "Settings (⌥S / Alt+S)",
    );
    assert.equal(settingsBtnBefore.getAttribute("aria-label"), "Open Settings");

    // Emit update-downloaded while in compact mode.
    await act(async () => {
      for (const listener of updaterListeners) {
        listener({ type: "downloaded", version: "0.32.1" });
      }
    });

    // Toast must stay hidden while compactMode is active.
    assert.equal(happyWin.document.querySelector('[role="status"]'), null);

    // Settings button must expose updated tooltip and aria-label.
    const settingsBtnAfter = happyWin.document.querySelector(
      'button[aria-label^="Open Settings"]',
    );
    assert.ok(settingsBtnAfter);
    assert.equal(
      settingsBtnAfter.getAttribute("title"),
      "Settings (⌥S / Alt+S) — Update ready to install",
    );
    assert.equal(
      settingsBtnAfter.getAttribute("aria-label"),
      "Open Settings — Update ready to install",
    );

    // Exit compact mode -> toast appears.
    const exitCompactBtn = Array.from(
      happyWin.document.querySelectorAll("button"),
    ).find(
      (btn) =>
        btn.getAttribute("aria-label") === "Exit compact mode" ||
        btn.getAttribute("title")?.includes("Exit compact mode"),
    );
    assert.ok(exitCompactBtn, "expected Exit compact mode button");

    await act(async () => {
      exitCompactBtn.click();
    });

    const toast = happyWin.document.querySelector('[role="status"]');
    assert.ok(toast, "expected toast to appear after exiting compact mode");
    assert.match(
      toast.textContent ?? "",
      /Update v0\.32\.1 is ready — restart to install\./,
    );

    // Dismissing the toast keeps it dismissed.
    const dismissBtn = toast.querySelector(
      'button[aria-label="Dismiss update notification"]',
    ) as HTMLButtonElement | null;
    assert.ok(dismissBtn);

    await act(async () => {
      dismissBtn.click();
    });

    assert.equal(happyWin.document.querySelector('[role="status"]'), null);
  });
});
