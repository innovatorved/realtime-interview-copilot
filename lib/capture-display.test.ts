import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildScreenDisplaysState,
  isValidCaptureDisplayPreference,
  normalizeCaptureDisplayPreference,
  resolveCaptureDisplay,
  type DisplayLike,
} from "../electron/captureDisplay";

const primaryDisplay: DisplayLike = {
  id: 1,
  label: "Built-in Retina Display",
  size: { width: 1512, height: 982 },
  scaleFactor: 2,
};

const externalDisplay: DisplayLike = {
  id: 2,
  label: "External 4K Monitor",
  size: { width: 3840, height: 2160 },
  scaleFactor: 1,
};

describe("captureDisplay preference validation", () => {
  it("accepts cursor, overlay, and display:<id> preferences", () => {
    assert.equal(isValidCaptureDisplayPreference("cursor"), true);
    assert.equal(isValidCaptureDisplayPreference("overlay"), true);
    assert.equal(isValidCaptureDisplayPreference("display:1"), true);
    assert.equal(isValidCaptureDisplayPreference("display:69733248"), true);
    assert.equal(isValidCaptureDisplayPreference("display:-1"), true);
  });

  it("rejects invalid preferences and normalizes them to cursor", () => {
    assert.equal(isValidCaptureDisplayPreference(""), false);
    assert.equal(isValidCaptureDisplayPreference("display:"), false);
    assert.equal(isValidCaptureDisplayPreference("display:abc"), false);
    assert.equal(isValidCaptureDisplayPreference(null), false);
    assert.equal(isValidCaptureDisplayPreference(undefined), false);

    assert.equal(normalizeCaptureDisplayPreference(undefined), "cursor");
    assert.equal(normalizeCaptureDisplayPreference("invalid"), "cursor");
    assert.equal(normalizeCaptureDisplayPreference("overlay"), "overlay");
    assert.equal(normalizeCaptureDisplayPreference("display:2"), "display:2");
  });
});

describe("resolveCaptureDisplay", () => {
  it("targets cursor display by default and falls back to primary if unavailable", () => {
    const resolved = resolveCaptureDisplay({
      preference: "cursor",
      displays: [primaryDisplay, externalDisplay],
      cursorDisplay: externalDisplay,
      overlayDisplay: primaryDisplay,
      primaryDisplay,
    });
    assert.equal(resolved.id, externalDisplay.id);

    const fallback = resolveCaptureDisplay({
      preference: "cursor",
      displays: [primaryDisplay, externalDisplay],
      cursorDisplay: null,
      overlayDisplay: externalDisplay,
      primaryDisplay,
    });
    assert.equal(fallback.id, primaryDisplay.id);
  });

  it("targets overlay display when preference is overlay", () => {
    const resolved = resolveCaptureDisplay({
      preference: "overlay",
      displays: [primaryDisplay, externalDisplay],
      cursorDisplay: externalDisplay,
      overlayDisplay: primaryDisplay,
      primaryDisplay,
    });
    assert.equal(resolved.id, primaryDisplay.id);
  });

  it("targets pinned display when connected", () => {
    const resolved = resolveCaptureDisplay({
      preference: "display:2",
      displays: [primaryDisplay, externalDisplay],
      cursorDisplay: primaryDisplay,
      overlayDisplay: primaryDisplay,
      primaryDisplay,
    });
    assert.equal(resolved.id, externalDisplay.id);
  });

  it("falls back to cursor display when a pinned monitor disconnects", () => {
    const resolved = resolveCaptureDisplay({
      preference: "display:999",
      displays: [primaryDisplay, externalDisplay],
      cursorDisplay: externalDisplay,
      overlayDisplay: primaryDisplay,
      primaryDisplay,
    });
    assert.equal(resolved.id, externalDisplay.id);
  });
});

describe("buildScreenDisplaysState", () => {
  it("formats display labels, physical resolutions, and flags", () => {
    const unlabeled: DisplayLike = {
      id: 3,
      label: "   ",
      size: { width: 1920, height: 1080 },
      scaleFactor: 1,
    };
    const state = buildScreenDisplaysState({
      preference: "display:2",
      displays: [primaryDisplay, externalDisplay, unlabeled],
      primaryDisplayId: primaryDisplay.id,
      overlayDisplayId: primaryDisplay.id,
    });

    assert.equal(state.preference, "display:2");
    assert.equal(state.effectivePreference, "display:2");
    assert.deepEqual(state.displays, [
      {
        id: 1,
        label: "Built-in Retina Display",
        width: 3024,
        height: 1964,
        isPrimary: true,
        isOverlayDisplay: true,
      },
      {
        id: 2,
        label: "External 4K Monitor",
        width: 3840,
        height: 2160,
        isPrimary: false,
        isOverlayDisplay: false,
      },
      {
        id: 3,
        label: "Display 3",
        width: 1920,
        height: 1080,
        isPrimary: false,
        isOverlayDisplay: false,
      },
    ]);
  });

  it("sets effectivePreference to cursor when pinned monitor is disconnected", () => {
    const state = buildScreenDisplaysState({
      preference: "display:2",
      displays: [primaryDisplay],
      primaryDisplayId: primaryDisplay.id,
      overlayDisplayId: primaryDisplay.id,
    });

    assert.equal(state.preference, "display:2");
    assert.equal(state.effectivePreference, "cursor");
  });
});
