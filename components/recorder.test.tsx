import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MIC_DEVICE_STORAGE_KEY } from "@/lib/transcription/audioDevices";

const GLOBAL_KEYS = [
  "window",
  "document",
  "location",
  "navigator",
  "localStorage",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "PointerEvent",
  "KeyboardEvent",
  "MouseEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
let happyWindow: Window | null = null;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

function installHappyDom(devices: MediaDeviceInfo[]) {
  for (const key of GLOBAL_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  happyWindow = new Window({ url: "http://localhost:3000/" });
  const win = happyWindow as unknown as Record<string, unknown>;
  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    clear: () => storageMap.clear(),
  };

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: happyWindow,
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: happyWindow.document,
  });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    writable: true,
    value: happyWindow.location,
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: storage,
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      platform: "MacIntel",
      mediaDevices: {
        enumerateDevices: async () => devices,
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    },
  });
  for (const key of [
    "HTMLElement",
    "Element",
    "Node",
    "Event",
    "PointerEvent",
    "KeyboardEvent",
    "MouseEvent",
  ] as const) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: win[key],
    });
  }
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });

  const div = happyWindow.document.createElement("div");
  happyWindow.document.body.appendChild(div);
  container = div as unknown as HTMLDivElement;
  root = createRoot(container);

  return { storageMap };
}

async function teardownHappyDom() {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container = null;
  if (happyWindow) {
    await happyWindow.happyDOM.close();
    happyWindow = null;
  }
  for (const key of GLOBAL_KEYS) {
    const desc = savedDescriptors.get(key);
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete (globalThis as Record<string, unknown>)[key];
    }
  }
  savedDescriptors.clear();
}

const SAMPLE_DEVICES = [
  {
    deviceId: "default",
    groupId: "g-1",
    kind: "audioinput",
    label: "MacBook Pro Microphone",
    toJSON: () => ({}),
  },
  {
    deviceId: "shure-mv7",
    groupId: "g-2",
    kind: "audioinput",
    label: "Shure MV7 USB Microphone",
    toJSON: () => ({}),
  },
  {
    deviceId: "speaker-1",
    groupId: "g-3",
    kind: "audiooutput",
    label: "External Speakers",
    toJSON: () => ({}),
  },
] as MediaDeviceInfo[];

describe("RecorderTranscriber reconnect control & inline mic picker", () => {
  let storageMap: Map<string, string>;

  beforeEach(() => {
    ({ storageMap } = installHappyDom(SAMPLE_DEVICES));
  });

  afterEach(async () => {
    await teardownHappyDom();
  });

  it("renders circular-arrow reconnect button and opens inline mic picker in full mode", async () => {
    const { AppBackdropProvider } = await import(
      "@/components/AppBackdropContext"
    );
    const { TranscriptionProvider } = await import(
      "@/components/TranscriptionContext"
    );
    const { default: RecorderTranscriber } = await import(
      "@/components/recorder"
    );

    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <RecorderTranscriber />
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    const reconnectBtn = document.querySelector(
      'button[aria-label="Reconnect audio"]',
    ) as HTMLButtonElement | null;
    assert.ok(reconnectBtn, "full mode should expose Reconnect audio button");
    assert.equal(
      reconnectBtn.getAttribute("title"),
      "Audio issues? Click to reconnect",
    );

    const pickerTrigger = document.querySelector(
      'button[aria-label="Select microphone"]',
    ) as HTMLButtonElement | null;
    assert.ok(
      pickerTrigger,
      "full mode should expose Select microphone button",
    );
    assert.equal(pickerTrigger.getAttribute("aria-expanded"), "false");

    await act(async () => {
      pickerTrigger.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    assert.equal(pickerTrigger.getAttribute("aria-expanded"), "true");
    const dialog = document.body.querySelector(
      '[role="dialog"][aria-label="Microphone input"]',
    );
    assert.ok(dialog, "microphone picker popover should render in portal");
    assert.match(dialog.textContent ?? "", /Auto-recover on/);
    assert.match(dialog.textContent ?? "", /MacBook Pro Microphone/);
    assert.match(dialog.textContent ?? "", /Shure MV7 USB Microphone/);
    assert.doesNotMatch(dialog.textContent ?? "", /External Speakers/);

    const radioButtons = Array.from(
      dialog.querySelectorAll('[role="radio"]'),
    ) as HTMLButtonElement[];
    assert.equal(radioButtons.length, 2);

    const shureButton = radioButtons.find((b) =>
      (b.textContent ?? "").includes("Shure MV7 USB Microphone"),
    );
    assert.ok(shureButton, "Shure MV7 option should be present");

    await act(async () => {
      shureButton.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    assert.equal(
      storageMap.get(MIC_DEVICE_STORAGE_KEY),
      "shure-mv7",
      "selected microphone deviceId should persist to localStorage",
    );
  });

  it("exposes reconnect button and mic picker popover in compact mode", async () => {
    const { AppBackdropProvider } = await import(
      "@/components/AppBackdropContext"
    );
    const { TranscriptionProvider } = await import(
      "@/components/TranscriptionContext"
    );
    const { default: RecorderTranscriber } = await import(
      "@/components/recorder"
    );

    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <RecorderTranscriber compact />
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    const reconnectBtn = document.querySelector(
      'button[aria-label="Reconnect audio"]',
    ) as HTMLButtonElement | null;
    assert.ok(
      reconnectBtn,
      "compact mode should expose Reconnect audio button",
    );
    assert.equal(
      reconnectBtn.getAttribute("title"),
      "Audio issues? Click to reconnect",
    );

    const pickerTrigger = document.querySelector(
      'button[aria-label="Select microphone"]',
    ) as HTMLButtonElement | null;
    assert.ok(
      pickerTrigger,
      "compact mode should expose Select microphone button",
    );

    await act(async () => {
      pickerTrigger.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });

    const dialog = document.body.querySelector(
      '[role="dialog"][aria-label="Microphone input"]',
    );
    assert.ok(dialog, "compact mic picker popover should open");
    assert.match(dialog.textContent ?? "", /Shure MV7 USB Microphone/);
  });
});
