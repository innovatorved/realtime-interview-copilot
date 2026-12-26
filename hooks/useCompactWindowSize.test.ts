import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMPACT_HEIGHT_CONTEXT_EXTRA,
  COMPACT_HEIGHT_IDLE,
  resolveCompactHeight,
} from "./useCompactWindowSize";

describe("resolveCompactHeight", () => {
  it("expands idle compact height by COMPACT_HEIGHT_CONTEXT_EXTRA when showContext opens", () => {
    const closed = resolveCompactHeight({
      showContext: false,
      askMode: false,
      hasVisibleOutput: false,
      hasTranscript: false,
      hasAttachedImages: false,
    });
    const open = resolveCompactHeight({
      showContext: true,
      askMode: false,
      hasVisibleOutput: false,
      hasTranscript: false,
      hasAttachedImages: false,
    });

    assert.equal(closed, COMPACT_HEIGHT_IDLE);
    assert.equal(open, COMPACT_HEIGHT_IDLE + COMPACT_HEIGHT_CONTEXT_EXTRA);
    assert.ok(
      COMPACT_HEIGHT_CONTEXT_EXTRA >= 240,
      "context extra height must fit the capped 240px CompactContextDrawer without clipping",
    );
  });

  it("adds COMPACT_HEIGHT_CONTEXT_EXTRA cleanly when output and Ask AI composer are visible", () => {
    const baseOutput = resolveCompactHeight({
      showContext: false,
      askMode: true,
      hasVisibleOutput: true,
      hasTranscript: false,
      hasAttachedImages: false,
    });
    const withContext = resolveCompactHeight({
      showContext: true,
      askMode: true,
      hasVisibleOutput: true,
      hasTranscript: false,
      hasAttachedImages: false,
    });

    assert.equal(withContext, baseOutput + COMPACT_HEIGHT_CONTEXT_EXTRA);
  });
});
