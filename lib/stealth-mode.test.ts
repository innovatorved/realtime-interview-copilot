import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveSkipTaskbar } from "../electron/stealthPolicy";
import { shouldIgnoreMouseEvent } from "../hooks/useClickThrough";

describe("resolveSkipTaskbar", () => {
  it("defaults to true on Windows when no user preference is persisted", () => {
    assert.equal(resolveSkipTaskbar("win32", undefined), true);
  });

  it("defaults to false on macOS and Linux when no user preference is persisted", () => {
    assert.equal(resolveSkipTaskbar("darwin", undefined), false);
    assert.equal(resolveSkipTaskbar("linux", undefined), false);
  });

  it("respects persisted user overrides on every platform", () => {
    assert.equal(resolveSkipTaskbar("win32", false), false);
    assert.equal(resolveSkipTaskbar("win32", true), true);
    assert.equal(resolveSkipTaskbar("darwin", true), true);
    assert.equal(resolveSkipTaskbar("linux", true), true);
  });
});

describe("shouldIgnoreMouseEvent", () => {
  it("keeps titlebar chrome clickable and body click-through during Stealth Lock (full mode)", () => {
    assert.equal(
      shouldIgnoreMouseEvent({
        compactMode: false,
        stealthLocked: true,
        isStealthChrome: true,
        isInteractive: true,
      }),
      false,
    );
    assert.equal(
      shouldIgnoreMouseEvent({
        compactMode: false,
        stealthLocked: true,
        isStealthChrome: false,
        isInteractive: true,
      }),
      true,
    );
    assert.equal(
      shouldIgnoreMouseEvent({
        compactMode: false,
        stealthLocked: true,
        isStealthChrome: false,
        isInteractive: false,
      }),
      true,
    );
  });

  it("keeps titlebar chrome clickable and body click-through during Stealth Lock (compact mode)", () => {
    assert.equal(
      shouldIgnoreMouseEvent({
        compactMode: true,
        stealthLocked: true,
        isStealthChrome: true,
        isInteractive: false,
      }),
      false,
    );
    assert.equal(
      shouldIgnoreMouseEvent({
        compactMode: true,
        stealthLocked: true,
        isStealthChrome: false,
        isInteractive: true,
      }),
      true,
    );
  });

  it("preserves normal compact-mode interactive hit-testing when Stealth Lock is off", () => {
    assert.equal(
      shouldIgnoreMouseEvent({
        compactMode: true,
        stealthLocked: false,
        isStealthChrome: false,
        isInteractive: true,
      }),
      false,
    );
    assert.equal(
      shouldIgnoreMouseEvent({
        compactMode: true,
        stealthLocked: false,
        isStealthChrome: false,
        isInteractive: false,
      }),
      true,
    );
  });

  it("never ignores mouse events in full mode when Stealth Lock is off", () => {
    assert.equal(
      shouldIgnoreMouseEvent({
        compactMode: false,
        stealthLocked: false,
        isStealthChrome: false,
        isInteractive: false,
      }),
      false,
    );
  });
});
