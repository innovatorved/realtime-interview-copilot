import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  disableLocalMode,
  enableLocalMode,
  isCloudSyncActive,
  isLocalModeEnabled,
  LOCAL_MODE_STORAGE_KEY,
  setCloudSyncActive,
} from "./local-mode";

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

beforeEach(() => {
  const storage = new MemoryStorage();
  const target = new EventTarget();
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: storage,
    dispatchEvent: (event: Event) => target.dispatchEvent(event),
    addEventListener: (type: string, listener: EventListener) =>
      target.addEventListener(type, listener),
    removeEventListener: (type: string, listener: EventListener) =>
      target.removeEventListener(type, listener),
  };
  setCloudSyncActive(false);
});

describe("local-mode persistence and cloud-sync flag", () => {
  it("defaults to disabled and persists enable/disable in localStorage", () => {
    assert.equal(isLocalModeEnabled(), false);

    enableLocalMode();
    assert.equal(isLocalModeEnabled(), true);
    assert.equal(window.localStorage.getItem(LOCAL_MODE_STORAGE_KEY), "1");

    disableLocalMode();
    assert.equal(isLocalModeEnabled(), false);
    assert.equal(window.localStorage.getItem(LOCAL_MODE_STORAGE_KEY), null);
  });

  it("tracks cloud-sync active runtime flag independently", () => {
    assert.equal(isCloudSyncActive(), false);
    setCloudSyncActive(true);
    assert.equal(isCloudSyncActive(), true);
    setCloudSyncActive(false);
    assert.equal(isCloudSyncActive(), false);
  });
});
