import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  acquireMicStreamWithFallback,
  buildMicAudioConstraints,
  isDeviceUnavailableError,
  listAudioInputDevices,
  loadSelectedMicDeviceId,
  MIC_DEVICE_STORAGE_KEY,
  normalizeMicDeviceId,
  saveSelectedMicDeviceId,
} from "./audioDevices";

let origLocalStorage: PropertyDescriptor | undefined;
let origNavigator: PropertyDescriptor | undefined;
let installed = false;

function restoreGlobals() {
  if (!installed) return;
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage);
  } else {
    delete (globalThis as Record<string, unknown>).localStorage;
  }
  if (origNavigator) {
    Object.defineProperty(globalThis, "navigator", origNavigator);
  } else {
    delete (globalThis as Record<string, unknown>).navigator;
  }
  installed = false;
}

function setupGlobals(overrides?: {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
}) {
  if (!installed) {
    origLocalStorage = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage",
    );
    origNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    installed = true;
  }
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      mediaDevices: {
        getUserMedia: overrides?.getUserMedia,
        enumerateDevices: overrides?.enumerateDevices,
      },
    },
  });
  return { store };
}

describe("audioDevices helpers", () => {
  afterEach(() => {
    restoreGlobals();
  });

  it("normalizes and persists selected microphone deviceId in localStorage", () => {
    const { store } = setupGlobals();

    assert.equal(normalizeMicDeviceId(""), null);
    assert.equal(normalizeMicDeviceId("default"), null);
    assert.equal(normalizeMicDeviceId("  usb-mic-1  "), "usb-mic-1");

    assert.equal(loadSelectedMicDeviceId(), null);

    saveSelectedMicDeviceId("usb-mic-1");
    assert.equal(store.get(MIC_DEVICE_STORAGE_KEY), "usb-mic-1");
    assert.equal(loadSelectedMicDeviceId(), "usb-mic-1");

    saveSelectedMicDeviceId("default");
    assert.equal(store.has(MIC_DEVICE_STORAGE_KEY), false);
    assert.equal(loadSelectedMicDeviceId(), null);
  });

  it("builds speech audio constraints with optional exact deviceId", () => {
    const defaultConstraints = buildMicAudioConstraints(null);
    assert.deepEqual(defaultConstraints, {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });

    const specificConstraints = buildMicAudioConstraints("shure-mv7");
    assert.deepEqual(specificConstraints, {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      deviceId: { exact: "shure-mv7" },
    });
  });

  it("falls back to OS default microphone when preferred deviceId is missing", async () => {
    const calls: MediaStreamConstraints[] = [];
    const fallbackStream = { id: "default-stream" } as unknown as MediaStream;

    setupGlobals({
      getUserMedia: async (constraints) => {
        calls.push(constraints);
        const audio = constraints.audio as MediaTrackConstraints;
        if (audio?.deviceId) {
          const err = new Error("Requested device not found");
          err.name = "OverconstrainedError";
          throw err;
        }
        return fallbackStream;
      },
    });

    const result = await acquireMicStreamWithFallback("airpods-pro");
    assert.equal(result.usedFallback, true);
    assert.equal(result.stream, fallbackStream);
    assert.equal(calls.length, 2);
    assert.deepEqual((calls[0].audio as MediaTrackConstraints).deviceId, {
      exact: "airpods-pro",
    });
    assert.equal((calls[1].audio as MediaTrackConstraints).deviceId, undefined);
  });

  it("propagates permission errors without falling back", async () => {
    assert.equal(
      isDeviceUnavailableError(
        Object.assign(new Error("denied"), { name: "NotAllowedError" }),
      ),
      false,
    );

    let calls = 0;
    setupGlobals({
      getUserMedia: async () => {
        calls++;
        const err = new Error("Permission denied");
        err.name = "NotAllowedError";
        throw err;
      },
    });

    await assert.rejects(
      () => acquireMicStreamWithFallback("usb-mic-1"),
      /Permission denied/,
    );
    assert.equal(calls, 1);
  });

  it("lists audioinput devices with deduplication and readable fallback labels", async () => {
    setupGlobals({
      enumerateDevices: async () =>
        [
          {
            deviceId: "default",
            groupId: "g1",
            kind: "audioinput",
            label: "Default - MacBook Pro Microphone",
            toJSON: () => ({}),
          },
          {
            deviceId: "speaker-1",
            groupId: "g2",
            kind: "audiooutput",
            label: "Speakers",
            toJSON: () => ({}),
          },
          {
            deviceId: "usb-1",
            groupId: "g3",
            kind: "audioinput",
            label: "Shure MV7 USB Microphone",
            toJSON: () => ({}),
          },
          {
            deviceId: "usb-2",
            groupId: "g4",
            kind: "audioinput",
            label: "",
            toJSON: () => ({}),
          },
        ] as MediaDeviceInfo[],
    });

    const devices = await listAudioInputDevices();
    assert.equal(devices.length, 3);
    assert.equal(devices[0].isDefault, true);
    assert.equal(devices[1].label, "Shure MV7 USB Microphone");
    assert.equal(devices[2].label, "Microphone 1");
  });
});
