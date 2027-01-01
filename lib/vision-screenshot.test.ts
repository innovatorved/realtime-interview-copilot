import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SCREENSHOT_INTENT_ID,
  getScreenshotIntentPreset,
  isVisionScreenshotDataUrl,
  SCREENSHOT_INTENT_PRESETS,
  VISION_FALLBACK_PROMPT,
} from "./vision-screenshot";

describe("vision screenshot intent presets", () => {
  it("exposes Solve, Debug error, Optimize, and Explain presets with distinct prompts", () => {
    assert.deepEqual(
      SCREENSHOT_INTENT_PRESETS.map((preset) => preset.label),
      ["Solve", "Debug error", "Optimize", "Explain"],
    );
    const prompts = new Set(
      SCREENSHOT_INTENT_PRESETS.map((preset) => preset.prompt),
    );
    assert.equal(prompts.size, 4);
  });

  it("resolves each preset by id and falls back to the default preset", () => {
    assert.equal(
      getScreenshotIntentPreset(DEFAULT_SCREENSHOT_INTENT_ID).id,
      "solve",
    );
    assert.equal(getScreenshotIntentPreset("debug-error").label, "Debug error");
    assert.equal(getScreenshotIntentPreset("optimize").label, "Optimize");
    assert.equal(getScreenshotIntentPreset("explain").label, "Explain");
    assert.equal(
      VISION_FALLBACK_PROMPT,
      getScreenshotIntentPreset(DEFAULT_SCREENSHOT_INTENT_ID).prompt,
    );
  });

  it("validates supported image data URLs", () => {
    assert.equal(
      isVisionScreenshotDataUrl("data:image/png;base64,iVBORw0KGgo="),
      true,
    );
    assert.equal(
      isVisionScreenshotDataUrl("data:image/webp;base64,UklGRg=="),
      true,
    );
    assert.equal(
      isVisionScreenshotDataUrl("data:image/svg+xml;base64,PHN2Zz4="),
      false,
    );
    assert.equal(isVisionScreenshotDataUrl("https://example.com/a.png"), false);
  });
});
