import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ByokStatus } from "@/electron";
import type { AppAnnouncement } from "@/lib/types";

let AppBackdropProvider: typeof import("@/components/AppBackdropContext").AppBackdropProvider;
let PopupQueue: typeof import("@/components/announcements/AppAnnouncements").PopupQueue;
let TermsPrivacyModal: typeof import("@/components/legal/TermsPrivacyModal").TermsPrivacyModal;
let ChecklistStatusIcon: typeof import("@/components/PreflightDrawer").ChecklistStatusIcon;
let PreflightDrawer: typeof import("@/components/PreflightDrawer").PreflightDrawer;
let SCREEN_RECORDING_OPEN_SETUP_EVENT: typeof import("@/components/ScreenRecordingOnboard").SCREEN_RECORDING_OPEN_SETUP_EVENT;
let ScreenRecordingOnboard: typeof import("@/components/ScreenRecordingOnboard").ScreenRecordingOnboard;
let TabProvider: typeof import("@/components/TabContext").TabProvider;
let Modal: typeof import("@/components/ui/modal").Modal;

let componentsLoaded = false;

async function loadComponents() {
  if (componentsLoaded) return;
  componentsLoaded = true;
  ({ AppBackdropProvider } = await import("@/components/AppBackdropContext"));
  ({ PopupQueue } = await import(
    "@/components/announcements/AppAnnouncements"
  ));
  ({ TermsPrivacyModal } = await import(
    "@/components/legal/TermsPrivacyModal"
  ));
  ({ ChecklistStatusIcon, PreflightDrawer } = await import(
    "@/components/PreflightDrawer"
  ));
  ({ SCREEN_RECORDING_OPEN_SETUP_EVENT, ScreenRecordingOnboard } = await import(
    "@/components/ScreenRecordingOnboard"
  ));
  ({ TabProvider } = await import("@/components/TabContext"));
  ({ Modal } = await import("@/components/ui/modal"));
}

const GLOBAL_KEYS = [
  "window",
  "document",
  "location",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Document",
  "EventTarget",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "FocusEvent",
  "CustomEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "NodeFilter",
  "AudioContext",
] as const;

let domWindow: Window;
let domDoc: Document;
let savedGlobals: Map<string, PropertyDescriptor | undefined>;
let root: Root | null = null;
let container: HTMLDivElement;

function applyHappyDomGlobals() {
  const assignGlobal = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  };

  assignGlobal("window", domWindow);
  assignGlobal("document", domWindow.document);
  assignGlobal("location", domWindow.location);
  assignGlobal("navigator", domWindow.navigator);
  assignGlobal("HTMLElement", domWindow.HTMLElement);
  assignGlobal("Element", domWindow.Element);
  assignGlobal("Node", domWindow.Node);
  assignGlobal("Document", domWindow.Document);
  assignGlobal("EventTarget", domWindow.EventTarget);
  assignGlobal("Event", domWindow.Event);
  assignGlobal("KeyboardEvent", domWindow.KeyboardEvent);
  assignGlobal("MouseEvent", domWindow.MouseEvent);
  assignGlobal("PointerEvent", domWindow.PointerEvent ?? domWindow.MouseEvent);
  assignGlobal("FocusEvent", domWindow.FocusEvent);
  assignGlobal("CustomEvent", domWindow.CustomEvent);
  assignGlobal("MutationObserver", domWindow.MutationObserver);
  assignGlobal("NodeFilter", domWindow.NodeFilter);
  assignGlobal("localStorage", domWindow.localStorage);
  assignGlobal("sessionStorage", domWindow.sessionStorage);
  assignGlobal("getComputedStyle", domWindow.getComputedStyle.bind(domWindow));
  assignGlobal(
    "requestAnimationFrame",
    domWindow.requestAnimationFrame.bind(domWindow),
  );
  assignGlobal(
    "cancelAnimationFrame",
    domWindow.cancelAnimationFrame.bind(domWindow),
  );
  assignGlobal("IS_REACT_ACT_ENVIRONMENT", true);
}

function installHappyDom() {
  savedGlobals = new Map();
  for (const key of GLOBAL_KEYS) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  domWindow = new Window({ url: "http://localhost:3000/" });
  domDoc = domWindow.document as unknown as Document;

  applyHappyDomGlobals();
}

async function teardownHappyDom() {
  await domWindow.happyDOM.close();
  for (const key of GLOBAL_KEYS) {
    const desc = savedGlobals.get(key);
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      Reflect.deleteProperty(globalThis, key);
    }
  }
}

async function flushMicrotasks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

function pressKey(
  key: string,
  options: { shiftKey?: boolean; target?: EventTarget } = {},
) {
  const target = options.target ?? domDoc.activeElement ?? domDoc.body;
  const event = new domWindow.KeyboardEvent("keydown", {
    key,
    shiftKey: options.shiftKey ?? false,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event as unknown as Event);
  return event;
}

function pointerDownOutside(target: Element) {
  const PointerEventCtor = domWindow.PointerEvent ?? domWindow.MouseEvent;
  target.dispatchEvent(
    new PointerEventCtor("pointerdown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerType: "mouse",
    }) as unknown as Event,
  );
  target.dispatchEvent(
    new PointerEventCtor("pointerup", {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerType: "mouse",
    }) as unknown as Event,
  );
  target.dispatchEvent(
    new domWindow.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
    }) as unknown as Event,
  );
}

describe("Radix Dialog modal accessibility across all dialog surfaces", () => {
  before(async () => {
    installHappyDom();
    await loadComponents();
  });

  after(async () => {
    await teardownHappyDom();
  });

  beforeEach(() => {
    applyHappyDomGlobals();
    domDoc.body.innerHTML = "";
    domWindow.localStorage.clear();
    domWindow.sessionStorage.clear();
    const win = domWindow as unknown as Window & {
      electronAPI?: Record<string, unknown>;
    };
    delete win.electronAPI;
    container = domDoc.createElement("div");
    domDoc.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    domDoc.body.innerHTML = "";
  });

  it("Modal moves focus inside on open, wraps Tab and Shift+Tab, dismisses on Escape, and restores focus to trigger", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button
            type="button"
            data-testid="trigger"
            onClick={() => setOpen(true)}
          >
            Open Modal
          </button>
          <Modal
            isOpen={open}
            onClose={() => setOpen(false)}
            title="Confirm Action"
          >
            <button type="button" data-testid="first-action">
              Cancel
            </button>
            <button type="button" data-testid="last-action">
              Confirm
            </button>
          </Modal>
        </div>
      );
    }

    await act(async () => {
      root?.render(<Harness />);
    });

    const trigger = domDoc.querySelector<HTMLButtonElement>(
      '[data-testid="trigger"]',
    );
    assert.ok(trigger);
    trigger.focus();
    assert.equal(domDoc.activeElement, trigger);

    await act(async () => {
      trigger.click();
    });
    await flushMicrotasks();

    const dialog = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog, "Dialog should be rendered");
    assert.ok(dialog.hasAttribute("data-clickable"));

    const overlay = dialog.parentElement;
    assert.ok(
      overlay?.hasAttribute("data-clickable"),
      "Overlay should preserve data-clickable",
    );
    assert.ok(
      overlay?.className.includes("z-[110]"),
      "Modal overlay should keep z-[110]",
    );

    const labelledBy = dialog.getAttribute("aria-labelledby");
    assert.ok(labelledBy, "Dialog should expose aria-labelledby");
    const titleEl = domDoc.getElementById(labelledBy);
    assert.equal(titleEl?.textContent, "Confirm Action");

    // Focus should move inside the dialog on open
    assert.ok(
      dialog.contains(domDoc.activeElement),
      "Focus should move inside dialog on open",
    );

    const closeBtn = dialog.querySelector<HTMLButtonElement>(
      'button[aria-label="Close"]',
    );
    const lastBtn = dialog.querySelector<HTMLButtonElement>(
      '[data-testid="last-action"]',
    );
    assert.ok(closeBtn && lastBtn);

    // Tab from last focusable control wraps to first focusable control
    lastBtn.focus();
    await act(async () => {
      pressKey("Tab", { target: lastBtn });
    });
    assert.equal(
      domDoc.activeElement,
      closeBtn,
      "Tab from last focusable element should wrap to first",
    );

    // Shift+Tab from first focusable control wraps to last focusable control
    await act(async () => {
      pressKey("Tab", { shiftKey: true, target: closeBtn });
    });
    assert.equal(
      domDoc.activeElement,
      lastBtn,
      "Shift+Tab from first focusable element should wrap to last",
    );

    // Pressing Escape dismisses the modal and restores focus to trigger
    await act(async () => {
      pressKey("Escape", { target: lastBtn });
    });
    await flushMicrotasks();

    assert.equal(
      domDoc.querySelector('[role="dialog"]'),
      null,
      "Dialog should close on Escape",
    );
    assert.equal(
      domDoc.activeElement,
      trigger,
      "Focus should return to trigger button on close",
    );
  });

  it("Modal respects dismissible={false} by blocking Escape and outside pointer down", async () => {
    let closed = false;
    await act(async () => {
      root?.render(
        <Modal
          isOpen
          dismissible={false}
          onClose={() => {
            closed = true;
          }}
          title="Required Notice"
        >
          <button type="button">Acknowledge</button>
        </Modal>,
      );
    });
    await flushMicrotasks();

    const dialog = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.querySelector('button[aria-label="Close"]'), null);

    await act(async () => {
      pressKey("Escape", { target: dialog });
    });
    await act(async () => {
      if (dialog.parentElement) {
        pointerDownOutside(dialog.parentElement);
      }
    });
    await flushMicrotasks();

    assert.equal(closed, false, "Non-dismissible modal must not close");
    assert.ok(domDoc.querySelector('[role="dialog"]'));
  });

  it("TermsPrivacyModal exposes a keyboard-focusable scrollable region with role='region' and restores focus on close", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button
            type="button"
            data-testid="terms-trigger"
            onClick={() => setOpen(true)}
          >
            Read Terms
          </button>
          <TermsPrivacyModal
            isOpen={open}
            onClose={() => setOpen(false)}
            onAccept={() => setOpen(false)}
          />
        </div>
      );
    }

    await act(async () => {
      root?.render(<Harness />);
    });

    const trigger = domDoc.querySelector<HTMLButtonElement>(
      '[data-testid="terms-trigger"]',
    );
    assert.ok(trigger);
    trigger.focus();

    await act(async () => {
      trigger.click();
    });
    await flushMicrotasks();

    const dialog = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog);

    const scrollRegion = dialog.querySelector<HTMLElement>(
      '[role="region"][tabindex="0"]',
    );
    assert.ok(
      scrollRegion,
      "Scrollable legal text container must have tabIndex={0} and role='region'",
    );
    assert.ok(
      scrollRegion.getAttribute("aria-label"),
      "Scrollable region must have an accessible aria-label",
    );
    assert.ok(scrollRegion.className.includes("overflow-y-auto"));

    // Focus can land on the scrollable region
    scrollRegion.focus();
    assert.equal(domDoc.activeElement, scrollRegion);

    // Escape closes and restores focus to trigger
    await act(async () => {
      pressKey("Escape", { target: scrollRegion });
    });
    await flushMicrotasks();

    assert.equal(domDoc.querySelector('[role="dialog"]'), null);
    assert.equal(domDoc.activeElement, trigger);
  });

  it("PopupQueue exposes aria-labelledby (including fallback when title is empty), traps focus, and respects dismissable flag", async () => {
    const dismissablePopup: AppAnnouncement = {
      id: "popup-1",
      kind: "popup",
      severity: "info",
      title: "",
      body: "System update available",
      ctaLabel: null,
      ctaUrl: null,
      audience: "all",
      status: "active",
      dismissable: true,
      startsAt: null,
      expiresAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const lockedPopup: AppAnnouncement = {
      id: "popup-2",
      kind: "popup",
      severity: "warning",
      title: "Action Required",
      body: "Please acknowledge this notice.",
      ctaLabel: null,
      ctaUrl: null,
      audience: "all",
      status: "active",
      dismissable: false,
      startsAt: null,
      expiresAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const dismissed: string[] = [];
    const acked: string[] = [];

    function Harness({ popups }: { popups: AppAnnouncement[] }) {
      return (
        <div>
          <button type="button" data-testid="bg-btn">
            Background Control
          </button>
          <PopupQueue
            popups={popups}
            onDismiss={(id) => dismissed.push(id)}
            onAck={(id) => acked.push(id)}
          />
        </div>
      );
    }

    // 1. Dismissable popup with empty title
    await act(async () => {
      root?.render(<Harness popups={[dismissablePopup]} />);
    });
    await flushMicrotasks();

    const bgBtn = domDoc.querySelector<HTMLButtonElement>(
      '[data-testid="bg-btn"]',
    );
    assert.ok(bgBtn);

    const dialog1 = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog1);
    assert.ok(dialog1.hasAttribute("data-clickable"));
    assert.ok(dialog1.parentElement?.hasAttribute("data-clickable"));
    assert.ok(dialog1.parentElement?.className.includes("z-[120]"));

    const labelledBy1 = dialog1.getAttribute("aria-labelledby");
    assert.ok(
      labelledBy1,
      "PopupQueue must expose aria-labelledby even when title is empty",
    );
    const fallbackTitle = domDoc.getElementById(labelledBy1);
    assert.equal(fallbackTitle?.textContent, "Announcement");
    assert.ok(fallbackTitle?.className.includes("sr-only"));

    // Escape dismisses when dismissable is true
    await act(async () => {
      pressKey("Escape", { target: dialog1 });
    });
    await flushMicrotasks();
    assert.deepEqual(dismissed, ["popup-1"]);
    assert.equal(domDoc.querySelector('[role="dialog"]'), null);

    // 2. Non-dismissable popup with title
    await act(async () => {
      root?.render(<Harness popups={[lockedPopup]} />);
    });
    await flushMicrotasks();

    const dialog2 = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog2);
    const labelledBy2 = dialog2.getAttribute("aria-labelledby");
    assert.ok(labelledBy2);
    assert.equal(
      domDoc.getElementById(labelledBy2)?.textContent,
      "Action Required",
    );
    assert.equal(dialog2.querySelector('button[aria-label="Close"]'), null);

    // Escape and outside pointer down are blocked
    await act(async () => {
      pressKey("Escape", { target: dialog2 });
    });
    await act(async () => {
      if (dialog2.parentElement) {
        pointerDownOutside(dialog2.parentElement);
      }
    });
    await flushMicrotasks();
    assert.ok(
      domDoc.querySelector('[role="dialog"]'),
      "Non-dismissable popup must stay open on Escape and outside click",
    );

    // Clicking "Got it" acknowledges and closes
    const gotItBtn = Array.from(dialog2.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Got it",
    );
    assert.ok(gotItBtn);
    await act(async () => {
      gotItBtn.click();
    });
    await flushMicrotasks();
    assert.deepEqual(acked, ["popup-2"]);
    assert.equal(domDoc.querySelector('[role="dialog"]'), null);
  });

  it("ScreenRecordingOnboard uses Radix Dialog on macOS with z-[90], traps focus, dismisses on Escape, and restores focus", async () => {
    const win = domWindow as unknown as Window & {
      electronAPI?: Record<string, unknown>;
    };
    win.electronAPI = {
      platform: "darwin",
      screen: {
        getAccess: async () => "denied",
        triggerPrompt: async () => {},
        openSettings: async () => {},
      },
      appRelaunch: async () => {},
    };
    // Start dismissed so we can open from a focused trigger via SCREEN_RECORDING_OPEN_SETUP_EVENT
    domWindow.localStorage.setItem("screen-onboard-dismissed-v1", "1");

    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TabProvider>
            <button
              type="button"
              data-testid="open-sro"
              onClick={() =>
                domWindow.dispatchEvent(
                  new domWindow.CustomEvent(SCREEN_RECORDING_OPEN_SETUP_EVENT),
                )
              }
            >
              Open Setup
            </button>
            <ScreenRecordingOnboard />
          </TabProvider>
        </AppBackdropProvider>,
      );
    });
    await flushMicrotasks();

    const trigger = domDoc.querySelector<HTMLButtonElement>(
      '[data-testid="open-sro"]',
    );
    assert.ok(trigger);
    trigger.focus();

    await act(async () => {
      trigger.click();
    });
    await flushMicrotasks();

    const dialog = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog, "macOS ScreenRecordingOnboard modal should open");
    assert.ok(dialog.hasAttribute("data-clickable"));
    assert.ok(dialog.parentElement?.hasAttribute("data-clickable"));
    assert.ok(dialog.parentElement?.className.includes("z-[90]"));

    const labelledBy = dialog.getAttribute("aria-labelledby");
    assert.ok(labelledBy);
    assert.equal(
      domDoc.getElementById(labelledBy)?.textContent,
      "Enable system audio capture",
    );
    assert.ok(dialog.contains(domDoc.activeElement));

    // Tab wraps inside dialog
    const buttons = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>("button"),
    );
    assert.ok(buttons.length >= 2);
    const firstBtn = buttons[0];
    const lastBtn = buttons[buttons.length - 1];
    lastBtn.focus();
    await act(async () => {
      pressKey("Tab", { target: lastBtn });
    });
    assert.equal(domDoc.activeElement, firstBtn);

    // Escape dismisses and restores focus to trigger
    await act(async () => {
      pressKey("Escape", { target: firstBtn });
    });
    await flushMicrotasks();

    assert.equal(domDoc.querySelector('[role="dialog"]'), null);
    assert.equal(domDoc.activeElement, trigger);
  });

  it("ScreenRecordingOnboard keeps Windows non-modal region intact", async () => {
    const win = domWindow as unknown as Window & {
      electronAPI?: Record<string, unknown>;
    };
    win.electronAPI = {
      platform: "win32",
      screen: {
        openSettings: async () => {},
      },
    };

    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TabProvider>
            <ScreenRecordingOnboard />
          </TabProvider>
        </AppBackdropProvider>,
      );
    });
    await flushMicrotasks();

    assert.equal(domDoc.querySelector('[role="dialog"]'), null);
    const region = domDoc.querySelector('[role="region"]');
    assert.ok(region, "Windows should render non-modal role='region'");
  });

  it("ScreenRecordingOnboard suppresses passive prompts on Settings but opens on SCREEN_RECORDING_OPEN_SETUP_EVENT", async () => {
    const win = domWindow as unknown as Window & {
      electronAPI?: Record<string, unknown>;
    };
    win.electronAPI = {
      platform: "darwin",
      screen: {
        getAccess: async () => "denied",
        triggerPrompt: async () => {},
        openSettings: async () => {},
      },
      appRelaunch: async () => {},
    };

    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TabProvider>
            <ScreenRecordingOnboard suppressPassive={true} />
          </TabProvider>
        </AppBackdropProvider>,
      );
    });
    await flushMicrotasks();

    // Neither unsolicited dialog nor passive reminder pill should appear
    assert.equal(domDoc.querySelector('[role="dialog"]'), null);
    assert.equal(
      domDoc.body.textContent?.includes("Screen Recording not enabled"),
      false,
    );

    // Explicit Open Setup event opens the guided modal on the first click
    await act(async () => {
      domWindow.dispatchEvent(
        new domWindow.CustomEvent(SCREEN_RECORDING_OPEN_SETUP_EVENT),
      );
    });
    await flushMicrotasks();

    const dialog = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog, "Open Setup should open guided dialog on Settings");
    assert.ok(
      dialog.textContent?.includes("Enable system audio capture"),
      "Guided setup title should be shown when permission is denied",
    );

    // Closing the dialog keeps passive reminder pill suppressed on Settings
    const laterBtn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Later",
    );
    assert.ok(laterBtn);
    await act(async () => {
      laterBtn.click();
    });
    await flushMicrotasks();

    assert.equal(domDoc.querySelector('[role="dialog"]'), null);
    assert.equal(
      domDoc.body.textContent?.includes("Screen Recording not enabled"),
      false,
    );
  });

  it("ScreenRecordingOnboard shows already-enabled confirmation when permission is granted and Open Setup is triggered", async () => {
    const win = domWindow as unknown as Window & {
      electronAPI?: Record<string, unknown>;
    };
    win.electronAPI = {
      platform: "darwin",
      screen: {
        getAccess: async () => "granted",
        triggerPrompt: async () => {},
        openSettings: async () => {},
      },
      appRelaunch: async () => {},
    };

    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TabProvider>
            <ScreenRecordingOnboard suppressPassive={true} />
          </TabProvider>
        </AppBackdropProvider>,
      );
    });
    await flushMicrotasks();

    assert.equal(domDoc.querySelector('[role="dialog"]'), null);

    await act(async () => {
      domWindow.dispatchEvent(
        new domWindow.CustomEvent(SCREEN_RECORDING_OPEN_SETUP_EVENT),
      );
    });
    await flushMicrotasks();

    const dialog = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog, "Confirmation dialog should open when already granted");
    assert.ok(dialog.textContent?.includes("Screen Recording is enabled"));
    assert.ok(dialog.textContent?.includes("Allowed"));

    const doneBtn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Done",
    );
    assert.ok(doneBtn);
    await act(async () => {
      doneBtn.click();
    });
    await flushMicrotasks();

    assert.equal(domDoc.querySelector('[role="dialog"]'), null);
  });

  it("PreflightDrawer traps focus, uses z-[70] and data-clickable, calls stopSelfTest on Escape/scrim/close, and restores focus", async () => {
    let trackStopCount = 0;
    let audioCloseCount = 0;

    Object.defineProperty(domWindow.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getDisplayMedia: async () => ({
          getVideoTracks: () => [],
          getTracks: () => [
            {
              stop: () => {
                trackStopCount += 1;
              },
              addEventListener: () => {},
            },
          ],
          getAudioTracks: () => [
            {
              stop: () => {
                trackStopCount += 1;
              },
              addEventListener: () => {},
            },
          ],
        }),
      },
    });

    class FakeAudioContext {
      createMediaStreamSource() {
        return { connect: () => {}, disconnect: () => {} };
      }
      createBiquadFilter() {
        return {
          type: "bandpass",
          frequency: { value: 0 },
          Q: { value: 0 },
          connect: () => {},
          disconnect: () => {},
        };
      }
      createAnalyser() {
        return {
          fftSize: 2048,
          smoothingTimeConstant: 0,
          getByteTimeDomainData: () => {},
          disconnect: () => {},
        };
      }
      close() {
        audioCloseCount += 1;
        return Promise.resolve();
      }
    }
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      writable: true,
      value: FakeAudioContext,
    });
    Object.defineProperty(domWindow, "AudioContext", {
      configurable: true,
      writable: true,
      value: FakeAudioContext,
    });

    let closeCount = 0;
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button
            type="button"
            data-testid="preflight-trigger"
            onClick={() => setOpen(true)}
          >
            Preflight
          </button>
          <PreflightDrawer
            open={open}
            status={null}
            isElectron={false}
            isTranscribing={false}
            onClose={() => {
              closeCount += 1;
              setOpen(false);
            }}
            onEditSettings={() => {}}
            onStartLiveCopilot={() => {}}
          />
        </div>
      );
    }

    await act(async () => {
      root?.render(<Harness />);
    });

    const trigger = domDoc.querySelector<HTMLButtonElement>(
      '[data-testid="preflight-trigger"]',
    );
    assert.ok(trigger);

    const openAndStartSelfTest = async () => {
      trigger.focus();
      await act(async () => {
        trigger.click();
      });
      await flushMicrotasks();

      const dialog = domDoc.querySelector<HTMLElement>('[role="dialog"]');
      assert.ok(dialog);
      const runBtn = Array.from(dialog.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Run 5s Audio Check"),
      );
      assert.ok(runBtn);
      await act(async () => {
        runBtn.click();
      });
      await flushMicrotasks();
      return dialog;
    };

    // 1. Escape path
    const dialog1 = await openAndStartSelfTest();
    assert.ok(dialog1.hasAttribute("data-clickable"));
    assert.ok(dialog1.className.includes("z-[70]"));
    const overlay1 = domDoc.querySelector<HTMLElement>(
      "div[data-clickable].fixed.inset-0",
    );
    assert.ok(overlay1?.className.includes("z-[70]"));
    assert.ok(dialog1.contains(domDoc.activeElement));

    // Verify Tab wrapping
    const focusables = Array.from(
      dialog1.querySelectorAll<HTMLButtonElement>("button:not([disabled])"),
    );
    assert.ok(focusables.length >= 2);
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    last.focus();
    await act(async () => {
      pressKey("Tab", { target: last });
    });
    assert.equal(domDoc.activeElement, first);

    const stopsBeforeEscape = trackStopCount;
    const closesBeforeEscape = audioCloseCount;
    await act(async () => {
      pressKey("Escape", { target: first });
    });
    await flushMicrotasks();
    assert.equal(closeCount, 1);
    assert.ok(
      trackStopCount > stopsBeforeEscape,
      "Escape must stop audio self-test tracks",
    );
    assert.ok(
      audioCloseCount > closesBeforeEscape,
      "Escape must close AudioContext",
    );
    assert.equal(
      domDoc.activeElement,
      trigger,
      "Escape must restore focus to trigger",
    );

    // 2. Scrim click (outside pointer down) path
    await openAndStartSelfTest();
    const overlay2 = domDoc.querySelector<HTMLElement>(
      "div[data-clickable].fixed.inset-0",
    );
    assert.ok(overlay2);
    const stopsBeforeScrim = trackStopCount;
    await act(async () => {
      pointerDownOutside(overlay2);
    });
    await flushMicrotasks();
    assert.equal(closeCount, 2);
    assert.ok(
      trackStopCount > stopsBeforeScrim,
      "Scrim click must stop audio self-test tracks",
    );
    assert.equal(domDoc.activeElement, trigger);

    // 3. Close button path
    const dialog3 = await openAndStartSelfTest();
    const closeBtn = dialog3.querySelector<HTMLButtonElement>(
      'button[aria-label="Close Preflight Check"]',
    );
    assert.ok(closeBtn);
    const stopsBeforeCloseBtn = trackStopCount;
    await act(async () => {
      closeBtn.click();
    });
    await flushMicrotasks();
    assert.equal(closeCount, 3);
    assert.ok(
      trackStopCount > stopsBeforeCloseBtn,
      "Close button must stop audio self-test tracks",
    );
    assert.equal(domDoc.activeElement, trigger);
  });

  it("ChecklistStatusIcon renders neutral non-green icon for idle status rather than CheckCircle2", async () => {
    await act(async () => {
      root?.render(
        <div>
          <ChecklistStatusIcon status="idle" />
          <ChecklistStatusIcon status="passed" />
        </div>,
      );
    });

    const idleIcon = container.querySelector('[data-checklist-status="idle"]');
    const passedIcon = container.querySelector(
      '[data-checklist-status="passed"]',
    );
    assert.ok(idleIcon, "Idle status should render an icon");
    assert.ok(passedIcon, "Passed status should render an icon");

    const idleClass = idleIcon.getAttribute("class") ?? "";
    const passedClass = passedIcon.getAttribute("class") ?? "";
    assert.ok(
      !idleClass.includes("text-accent-text"),
      "Idle icon must not use green accent text",
    );
    assert.ok(
      !idleClass.includes("lucide-circle-check"),
      "Idle icon must not render CheckCircle2",
    );
    assert.ok(
      idleClass.includes("text-text-tertiary"),
      "Idle icon should use muted text-text-tertiary color",
    );
    assert.ok(
      passedClass.includes("text-accent-text"),
      "Passed icon should use green accent text",
    );
  });

  it("PreflightDrawer auto-runs AI and STT checks in parallel, gates verification on passed states, exposes Run all checks, and always shows STT Edit when configured", async () => {
    const makeDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    type TestResult = { ok: boolean; latencyMs?: number; message: string };
    let llmDeferred = makeDeferred<TestResult>();
    let sttDeferred = makeDeferred<TestResult>();
    let llmCallCount = 0;
    let sttCallCount = 0;
    let audioStartCount = 0;

    const audioTrackListeners: Array<() => void> = [];
    Object.defineProperty(domWindow.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getDisplayMedia: async () => {
          audioStartCount += 1;
          return {
            getVideoTracks: () => [],
            getTracks: () => [{ stop: () => {}, addEventListener: () => {} }],
            getAudioTracks: () => [
              {
                stop: () => {},
                addEventListener: (event: string, cb: () => void) => {
                  if (event === "ended") audioTrackListeners.push(cb);
                },
              },
            ],
          };
        },
      },
    });

    class LoudAudioContext {
      createMediaStreamSource() {
        return { connect: () => {}, disconnect: () => {} };
      }
      createBiquadFilter() {
        return {
          type: "bandpass",
          frequency: { value: 0 },
          Q: { value: 0 },
          connect: () => {},
          disconnect: () => {},
        };
      }
      createAnalyser() {
        return {
          fftSize: 512,
          smoothingTimeConstant: 0,
          getByteTimeDomainData: (buf: Uint8Array) => {
            for (let i = 0; i < buf.length; i++) {
              buf[i] = i % 2 === 0 ? 160 : 96;
            }
          },
          disconnect: () => {},
        };
      }
      close() {
        return Promise.resolve();
      }
    }
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      writable: true,
      value: LoudAudioContext,
    });
    Object.defineProperty(domWindow, "AudioContext", {
      configurable: true,
      writable: true,
      value: LoudAudioContext,
    });

    const configuredStatus: ByokStatus = {
      sttProvider: "deepgram",
      deepgram: {
        tokenLast4: "9876",
        baseUrl: "https://api.deepgram.com",
        host: "api.deepgram.com",
        model: "nova-3",
      },
      openai: {
        tokenLast4: "1234",
        baseUrl: "https://api.openai.com/v1",
        host: "api.openai.com",
        modelName: "gpt-4.1-mini",
      },
      llmProviders: [
        {
          id: "default",
          name: "OpenAI",
          tokenLast4: "1234",
          baseUrl: "https://api.openai.com/v1",
          host: "api.openai.com",
          modelName: "gpt-4.1-mini",
        },
      ],
      activeLlmProviderId: "default",
      openaiStt: null,
      encryptionAvailable: true,
    };

    const win = domWindow as unknown as Window & {
      electronAPI?: Record<string, unknown>;
    };
    win.electronAPI = {
      platform: "win32",
      byok: {
        getStatus: async () => configuredStatus,
        testLlm: () => {
          llmCallCount += 1;
          return llmDeferred.promise;
        },
        testStt: () => {
          sttCallCount += 1;
          return sttDeferred.promise;
        },
      },
    };

    let verifiedCount = 0;
    const editedSections: string[] = [];

    function Harness({ initialOpen = true }: { initialOpen?: boolean }) {
      const [open, setOpen] = useState(initialOpen);
      return (
        <div>
          <button
            type="button"
            data-testid="reopen-preflight"
            onClick={() => setOpen(true)}
          >
            Open
          </button>
          <PreflightDrawer
            open={open}
            status={configuredStatus}
            isElectron={false}
            isTranscribing={false}
            onClose={() => setOpen(false)}
            onEditSettings={(section) => editedSections.push(section)}
            onStartLiveCopilot={() => {}}
            onVerified={() => {
              verifiedCount += 1;
            }}
          />
        </div>
      );
    }

    await act(async () => {
      root?.render(<Harness />);
    });
    await flushMicrotasks();

    // Both AI and STT checks started in parallel on open
    assert.equal(llmCallCount, 1, "AI check should auto-run on drawer open");
    assert.equal(sttCallCount, 1, "STT check should auto-run on drawer open");

    const dialog = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog, "PreflightDrawer dialog should render");

    // While testing, neither Card 1 nor Card 2 shows a green passed checkmark
    const testingIcons = dialog.querySelectorAll(
      '[data-checklist-status="testing"]',
    );
    assert.equal(
      testingIcons.length,
      2,
      "Both AI and STT cards should show testing spinners while in-flight",
    );

    // Card 2 Edit button is visible even while testing
    const editButtonsWhileTesting = Array.from(
      dialog.querySelectorAll("button"),
    ).filter((b) => b.textContent?.trim() === "Edit");
    assert.equal(
      editButtonsWhileTesting.length,
      2,
      "Both Card 1 and Card 2 should show Edit buttons when configured (testing state)",
    );

    // Complete 5s audio self-test while AI & STT are still testing -> must NOT persist verification
    const runAudioBtn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("Run 5s Audio Check"),
    );
    assert.ok(runAudioBtn);
    await act(async () => {
      runAudioBtn.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 90));
    });
    const stopAudioBtn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("Stop Check"),
    );
    assert.ok(stopAudioBtn);
    await act(async () => {
      stopAudioBtn.click();
    });
    await flushMicrotasks();

    assert.equal(
      verifiedCount,
      0,
      "Completing audio self-test while AI/STT checks are testing must not call onVerified",
    );
    assert.equal(
      domWindow.localStorage.getItem("preflight.verified.v1"),
      null,
      "Completing audio self-test while AI/STT checks are testing must not persist verification",
    );

    // Fail AI check and pass STT check -> still must NOT persist verification, and Edit stays visible
    await act(async () => {
      llmDeferred.resolve({
        ok: false,
        message: "401 Unauthorized Bearer sk-topsecretvalue123456",
      });
      sttDeferred.resolve({ ok: true, latencyMs: 42, message: "Connected" });
    });
    await flushMicrotasks();

    assert.equal(
      verifiedCount,
      0,
      "Failed AI check must block verification persistence",
    );
    assert.equal(domWindow.localStorage.getItem("preflight.verified.v1"), null);
    assert.ok(
      !dialog.textContent?.includes("sk-topsecretvalue123456"),
      "Provider error message must be scrubbed of API keys",
    );

    // Card 2 Edit button remains visible when sttCheck is passed
    const editButtonsWhenPassed = Array.from(
      dialog.querySelectorAll("button"),
    ).filter((b) => b.textContent?.trim() === "Edit");
    assert.equal(
      editButtonsWhenPassed.length,
      2,
      "Card 2 Edit button must remain visible when sttCheck.state is passed",
    );

    // Close via "Skip for now" and reopen with same status -> autoTestedKeyRef prevents duplicate auto-runs
    const skipBtn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Skip for now",
    );
    assert.ok(skipBtn, "Skip for now button should be preserved");
    await act(async () => {
      skipBtn.click();
    });
    await flushMicrotasks();
    assert.equal(domWindow.localStorage.getItem("preflight.verified.v1"), null);

    const reopenBtn = domDoc.querySelector<HTMLButtonElement>(
      '[data-testid="reopen-preflight"]',
    );
    assert.ok(reopenBtn);
    await act(async () => {
      reopenBtn.click();
    });
    await flushMicrotasks();
    assert.equal(
      llmCallCount,
      1,
      "Reopening with same statusSignature must not duplicate automatic AI check",
    );
    assert.equal(
      sttCallCount,
      1,
      "Reopening with same statusSignature must not duplicate automatic STT check",
    );

    // Click "Run all checks" -> re-runs AI, STT, and audio self-test
    llmDeferred = makeDeferred<TestResult>();
    sttDeferred = makeDeferred<TestResult>();
    const dialog2 = domDoc.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog2);
    const runAllBtn = Array.from(dialog2.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Run all checks"),
    );
    assert.ok(runAllBtn, "Run all checks button should be rendered");
    const audioStartsBefore = audioStartCount;
    await act(async () => {
      runAllBtn.click();
    });
    await flushMicrotasks();
    assert.equal(llmCallCount, 2, "Run all checks should re-run AI check");
    assert.equal(sttCallCount, 2, "Run all checks should re-run STT check");
    assert.equal(
      audioStartCount,
      audioStartsBefore + 1,
      "Run all checks should start the 5s audio self-test",
    );

    // Let audio detect signal, stop to pass, and resolve AI + STT as passed -> persists verification
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 90));
    });
    const stopAudioBtn2 = Array.from(dialog2.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("Stop Check"),
    );
    assert.ok(stopAudioBtn2);
    await act(async () => {
      stopAudioBtn2.click();
      llmDeferred.resolve({ ok: true, latencyMs: 88, message: "Connected" });
      sttDeferred.resolve({ ok: true, latencyMs: 35, message: "Connected" });
    });
    await flushMicrotasks();

    assert.ok(
      verifiedCount >= 1,
      "Passing all four checks should call onVerified",
    );
    assert.ok(
      domWindow.localStorage.getItem("preflight.verified.v1"),
      "Passing all four checks should persist preflight.verified.v1",
    );

    // Clicking Card 2 Edit button routes to STT settings
    const card2EditBtns = Array.from(dialog2.querySelectorAll("button")).filter(
      (b) => b.textContent?.trim() === "Edit",
    );
    assert.equal(card2EditBtns.length, 2);
    await act(async () => {
      card2EditBtns[1].click();
    });
    await flushMicrotasks();
    assert.deepEqual(editedSections, ["stt"]);
  });
});
