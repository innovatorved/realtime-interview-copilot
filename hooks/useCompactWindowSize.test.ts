import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMPACT_HEIGHT_IDLE,
  resolveCompactHeight,
} from "./useCompactWindowSize";

describe("resolveCompactHeight", () => {
  it("returns idle height when no panels are open", () => {
    assert.equal(
      resolveCompactHeight({
        showContext: false,
        askMode: false,
        hasVisibleOutput: false,
        hasTranscript: false,
        hasAttachedImages: false,
      }),
      COMPACT_HEIGHT_IDLE,
    );
  });

  it("adds dedicated ticker height when both output and expanded transcript ticker are active", () => {
    const outputOnly = resolveCompactHeight({
      showContext: false,
      askMode: false,
      hasVisibleOutput: true,
      hasTranscript: false,
      hasAttachedImages: false,
    });
    const outputWithTicker = resolveCompactHeight({
      showContext: false,
      askMode: false,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAttachedImages: false,
    });
    const outputWithCollapsedTicker = resolveCompactHeight({
      showContext: false,
      askMode: false,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: true,
      hasAttachedImages: false,
    });

    assert.ok(outputWithTicker > outputOnly);
    assert.equal(outputWithTicker - outputOnly, 72);
    assert.ok(outputWithCollapsedTicker > outputOnly);
    assert.ok(outputWithCollapsedTicker < outputWithTicker);
  });

  it("accumulates height cleanly when context drawer and ask composer are toggled alongside ticker and output", () => {
    const base = resolveCompactHeight({
      showContext: false,
      askMode: false,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAttachedImages: false,
    });
    const withContext = resolveCompactHeight({
      showContext: true,
      askMode: false,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAttachedImages: false,
    });
    const withContextAndAsk = resolveCompactHeight({
      showContext: true,
      askMode: true,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAttachedImages: false,
    });
    const withImages = resolveCompactHeight({
      showContext: true,
      askMode: true,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAttachedImages: true,
    });

    assert.equal(withContext - base, 120);
    assert.equal(withContextAndAsk - withContext, 72);
    assert.equal(withImages - withContext, 120);
  });

  it("shrinks height when transcript list is collapsed without output", () => {
    const expanded = resolveCompactHeight({
      showContext: false,
      askMode: false,
      hasVisibleOutput: false,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAttachedImages: false,
    });
    const collapsed = resolveCompactHeight({
      showContext: false,
      askMode: false,
      hasVisibleOutput: false,
      hasTranscript: true,
      transcriptCollapsed: true,
      hasAttachedImages: false,
    });

    assert.equal(expanded, 280);
    assert.ok(collapsed > COMPACT_HEIGHT_IDLE);
    assert.ok(collapsed < expanded);
  });

  it("adds transcript height allowance when ask composer is open without output", () => {
    const askOnly = resolveCompactHeight({
      showContext: false,
      askMode: true,
      hasVisibleOutput: false,
      hasTranscript: false,
      hasAttachedImages: false,
    });
    const askWithTranscript = resolveCompactHeight({
      showContext: false,
      askMode: true,
      hasVisibleOutput: false,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAttachedImages: false,
    });

    assert.equal(askWithTranscript - askOnly, 72);
  });
});
