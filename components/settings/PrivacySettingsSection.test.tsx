import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window as HappyDomWindow } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  GlobalShortcutsStatus,
  ScreenCaptureOptions,
  ScreenCaptureResult,
} from "@/electron";

let PrivacySettingsSection: typeof import("./PrivacySettingsSection").PrivacySettingsSection;
let resolveStealthPreviewStatus: typeof import("./PrivacySettingsSection").resolveStealthPreviewStatus;

let domWindow: HappyDomWindow;
let domDoc: Document;
let container: HTMLDivElement;
let root: Root | null = null;
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

function installDom() {
  domWindow = new HappyDomWindow({ url: "http://localhost/" });
  domDoc = domWindow.document as unknown as Document;

  const globalsToPatch: Record<string, unknown> = {
    window: domWindow,
    document: domDoc,
    navigator: domWindow.navigator,
    HTMLElement: domWindow.HTMLElement,
    Element: domWindow.Element,
    Node: domWindow.Node,
    Event: domWindow.Event,
    CustomEvent: domWindow.CustomEvent,
    KeyboardEvent: domWindow.KeyboardEvent,
    MouseEvent: domWindow.MouseEvent,
    localStorage: domWindow.localStorage,
    getComputedStyle: domWindow.getComputedStyle.bind(domWindow),
    requestAnimationFrame: (cb: FrameRequestCallback) =>
      setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  };

  for (const [key, value] of Object.entries(globalsToPatch)) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }

  container = domDoc.createElement("div");
  domDoc.body.appendChild(container);
  root = createRoot(container);
}

function teardownDom() {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  domWindow?.close();
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete (globalThis as Record<string, unknown>)[key];
    }
  }
  savedGlobals.clear();
}

async function flushMicrotasks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function makeShortcutsStatus(
  accelerator: string,
  enabled = true,
): GlobalShortcutsStatus {
  return {
    enabled,
    shortcuts: [
      {
        action: "toggle-visibility",
        accelerator,
        defaultAccelerator: "CommandOrControl+Shift+H",
        isCustom: accelerator !== "CommandOrControl+Shift+H",
        label: "Show / Hide Overlay",
        description: "Hide or reveal the copilot window.",
        registered: enabled,
      },
    ],
  };
}

describe("PrivacySettingsSection stealth verification and dynamic shortcuts", () => {
  beforeEach(async () => {
    installDom();
    if (!PrivacySettingsSection) {
      ({ PrivacySettingsSection, resolveStealthPreviewStatus } = await import(
        "./PrivacySettingsSection"
      ));
    }
  });

  afterEach(() => {
    teardownDom();
  });

  it("maps stealth capture metadata to verified, warning, and inactive states", () => {
    assert.equal(
      resolveStealthPreviewStatus({
        dataUrl: "data:image/jpeg;base64,abc",
        contentProtectionEnabled: true,
        capturedDisplayId: 2,
        overlayDisplayId: 2,
        capturedOverlayDisplay: true,
      }).tone,
      "verified",
    );

    const inactive = resolveStealthPreviewStatus({
      dataUrl: "data:image/jpeg;base64,abc",
      contentProtectionEnabled: false,
      capturedDisplayId: 2,
      overlayDisplayId: 2,
      capturedOverlayDisplay: true,
    });
    assert.equal(inactive.tone, "inactive");
    assert.ok(inactive.message.includes("Content protection is inactive"));

    const differentDisplay = resolveStealthPreviewStatus({
      dataUrl: "data:image/jpeg;base64,abc",
      contentProtectionEnabled: true,
      capturedDisplayId: 1,
      overlayDisplayId: 2,
      capturedOverlayDisplay: false,
    });
    assert.equal(differentDisplay.tone, "warning");
    assert.ok(
      differentDisplay.message.includes("Captured a different display"),
    );

    const unverifiedDisplay = resolveStealthPreviewStatus({
      dataUrl: "data:image/jpeg;base64,abc",
      contentProtectionEnabled: true,
      capturedDisplayId: null,
      overlayDisplayId: 2,
      capturedOverlayDisplay: false,
    });
    assert.equal(unverifiedDisplay.tone, "warning");
    assert.ok(
      unverifiedDisplay.message.includes("Could not verify overlay monitor"),
    );
  });

  it("requests overlay target capture and renders distinct preview status states", async () => {
    const captureCalls: Array<ScreenCaptureOptions | undefined> = [];
    let nextResult: ScreenCaptureResult = {
      success: true,
      dataUrl: "data:image/jpeg;base64,ZmFrZQ==",
      contentProtectionEnabled: false,
      capturedDisplayId: 1,
      overlayDisplayId: 1,
      capturedOverlayDisplay: true,
    };

    const win = domWindow as unknown as {
      electronAPI?: Record<string, unknown>;
    };
    win.electronAPI = {
      platform: "win32",
      windowGetStealthStatus: async () => ({
        contentProtectionEnabled: false,
        platform: "win32",
        skipTaskbar: false,
      }),
      screen: {
        capture: async (options?: ScreenCaptureOptions) => {
          captureCalls.push(options);
          return nextResult;
        },
      },
    };

    await act(async () => {
      root?.render(
        <PrivacySettingsSection
          status={null}
          isElectron={true}
          termsAccepted={true}
          onOpenTerms={() => {}}
          onCleared={async () => {}}
          onError={() => {}}
          onInfo={() => {}}
        />,
      );
    });
    await flushMicrotasks();

    const findTestBtn = () =>
      Array.from(container.querySelectorAll("button")).find(
        (b) =>
          b.textContent?.includes("Test Stealth Mode") ||
          b.textContent?.includes("Retest Capture"),
      );

    // 1. Protection inactive -> warning/inactive, never green verified
    const btn1 = findTestBtn();
    assert.ok(btn1);
    await act(async () => {
      btn1.click();
    });
    await flushMicrotasks();

    assert.deepEqual(captureCalls[0], { target: "overlay" });
    const status1 = container.querySelector<HTMLElement>(
      "[data-stealth-preview-status]",
    );
    assert.ok(status1);
    assert.equal(status1.dataset.stealthPreviewStatus, "inactive");
    assert.equal(
      status1.textContent?.includes("Overlay absent from captured frame"),
      false,
    );

    // 2. Protection active, different display -> amber warning
    nextResult = {
      success: true,
      dataUrl: "data:image/jpeg;base64,ZmFrZQ==",
      contentProtectionEnabled: true,
      capturedDisplayId: 1,
      overlayDisplayId: 2,
      capturedOverlayDisplay: false,
    };
    const btn2 = findTestBtn();
    assert.ok(btn2);
    await act(async () => {
      btn2.click();
    });
    await flushMicrotasks();

    const status2 = container.querySelector<HTMLElement>(
      "[data-stealth-preview-status]",
    );
    assert.ok(status2);
    assert.equal(status2.dataset.stealthPreviewStatus, "warning");
    assert.ok(status2.textContent?.includes("Captured a different display"));

    // 3. Protection active + overlay monitor matched -> green verified
    nextResult = {
      success: true,
      dataUrl: "data:image/jpeg;base64,ZmFrZQ==",
      contentProtectionEnabled: true,
      capturedDisplayId: 2,
      overlayDisplayId: 2,
      capturedOverlayDisplay: true,
    };
    const btn3 = findTestBtn();
    assert.ok(btn3);
    await act(async () => {
      btn3.click();
    });
    await flushMicrotasks();

    const status3 = container.querySelector<HTMLElement>(
      "[data-stealth-preview-status]",
    );
    assert.ok(status3);
    assert.equal(status3.dataset.stealthPreviewStatus, "verified");
    assert.ok(
      status3.textContent?.includes("Overlay absent from captured frame"),
    );
  });

  it("renders dynamic Windows taskbar shortcut hints, updates live, and handles paused shortcuts", async () => {
    let statusListener: ((status: GlobalShortcutsStatus) => void) | null = null;
    const infoMessages: Array<string | null> = [];
    let skipTaskbar = false;

    const win = domWindow as unknown as {
      electronAPI?: Record<string, unknown>;
    };
    win.electronAPI = {
      platform: "win32",
      windowGetStealthStatus: async () => ({
        contentProtectionEnabled: true,
        platform: "win32",
        skipTaskbar: false,
      }),
      windowSetSkipTaskbar: async (flag: boolean) => {
        skipTaskbar = flag;
        return skipTaskbar;
      },
      shortcuts: {
        getStatus: async () => makeShortcutsStatus("Alt+Shift+V", true),
        onStatusChanged: (cb: (status: GlobalShortcutsStatus) => void) => {
          statusListener = cb;
          return () => {
            statusListener = null;
          };
        },
      },
    };

    await act(async () => {
      root?.render(
        <PrivacySettingsSection
          status={null}
          isElectron={true}
          termsAccepted={true}
          onOpenTerms={() => {}}
          onCleared={async () => {}}
          onError={() => {}}
          onInfo={(msg) => infoMessages.push(msg)}
        />,
      );
    });
    await flushMicrotasks();

    const kbdTexts = () =>
      Array.from(container.querySelectorAll("kbd")).map((el) => el.textContent);
    assert.deepEqual(kbdTexts(), ["Alt", "Shift", "V"]);

    // Toggle Hide from Windows Taskbar -> info banner uses Alt+Shift+V
    const taskbarSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Hide from Windows Taskbar"]',
    );
    assert.ok(taskbarSwitch);
    await act(async () => {
      taskbarSwitch.click();
    });
    await flushMicrotasks();
    assert.equal(
      infoMessages.at(-1),
      "Hidden from Windows taskbar. Press Alt+Shift+V anytime to show or hide the window.",
    );

    // Live shortcut update via onStatusChanged without reload
    await act(async () => {
      statusListener?.(makeShortcutsStatus("CommandOrControl+Alt+K", true));
    });
    await flushMicrotasks();
    assert.deepEqual(kbdTexts(), ["Ctrl", "Alt", "K"]);

    // Uncheck then re-check to verify updated info message
    await act(async () => {
      taskbarSwitch.click();
    });
    await flushMicrotasks();
    await act(async () => {
      taskbarSwitch.click();
    });
    await flushMicrotasks();
    assert.equal(
      infoMessages.at(-1),
      "Hidden from Windows taskbar. Press Ctrl+Alt+K anytime to show or hide the window.",
    );

    // Paused global shortcuts state
    await act(async () => {
      statusListener?.(makeShortcutsStatus("CommandOrControl+Alt+K", false));
    });
    await flushMicrotasks();
    assert.ok(
      container.textContent?.includes("Global shortcuts are paused"),
      "Inline hint should warn when global shortcuts are paused",
    );

    // Uncheck then re-check while paused
    await act(async () => {
      taskbarSwitch.click();
    });
    await flushMicrotasks();
    await act(async () => {
      taskbarSwitch.click();
    });
    await flushMicrotasks();
    assert.ok(
      infoMessages.at(-1)?.includes("Global shortcuts are paused"),
      "Taskbar toggle info banner should warn when global shortcuts are paused",
    );
  });
});
