import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMPACT_HEIGHT_ALERT_EXPANDED_EXTRA,
  COMPACT_HEIGHT_ALERT_EXTRA,
  COMPACT_HEIGHT_CONTEXT_EXTRA,
  COMPACT_HEIGHT_IDLE,
  COMPACT_HEIGHT_STYLE_TRAY_EXTRA,
  COMPACT_HEIGHT_UNDO_EXTRA,
  COMPACT_WINDOW_WIDTH_DEFAULT,
  COMPACT_WINDOW_WIDTH_PRESETS,
  type CompactLayoutState,
  resolveCompactHeight,
  resolveCompactWidth,
} from "./useCompactWindowSize";

const BASE_IDLE: CompactLayoutState = {
  showContext: false,
  askMode: false,
  hasVisibleOutput: false,
  hasTranscript: false,
  hasAttachedImages: false,
};

describe("resolveCompactHeight", () => {
  it("returns idle height when no panels or alerts are open", () => {
    assert.equal(resolveCompactHeight(BASE_IDLE), COMPACT_HEIGHT_IDLE);
  });

  it("adds compact alert strip height when hasAlert is true", () => {
    assert.equal(
      resolveCompactHeight({ ...BASE_IDLE, hasAlert: true }),
      COMPACT_HEIGHT_IDLE + COMPACT_HEIGHT_ALERT_EXTRA,
    );
  });

  it("adds expanded alert height when hasAlert and alertExpanded are true", () => {
    assert.equal(
      resolveCompactHeight({
        ...BASE_IDLE,
        hasAlert: true,
        alertExpanded: true,
      }),
      COMPACT_HEIGHT_IDLE + COMPACT_HEIGHT_ALERT_EXPANDED_EXTRA,
    );
  });

  it("ignores alertExpanded when hasAlert is false", () => {
    assert.equal(
      resolveCompactHeight({
        ...BASE_IDLE,
        hasAlert: false,
        alertExpanded: true,
      }),
      COMPACT_HEIGHT_IDLE,
    );
  });

  it("expands idle compact height by COMPACT_HEIGHT_CONTEXT_EXTRA when showContext opens", () => {
    const closed = resolveCompactHeight(BASE_IDLE);
    const open = resolveCompactHeight({
      ...BASE_IDLE,
      showContext: true,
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
      ...BASE_IDLE,
      askMode: true,
      hasVisibleOutput: true,
    });
    const withContext = resolveCompactHeight({
      ...BASE_IDLE,
      showContext: true,
      askMode: true,
      hasVisibleOutput: true,
    });

    assert.equal(withContext, baseOutput + COMPACT_HEIGHT_CONTEXT_EXTRA);
  });

  it("adds alert height on top of output, context, and ask composer panels", () => {
    const withoutAlert = resolveCompactHeight({
      showContext: true,
      askMode: true,
      hasVisibleOutput: true,
      hasTranscript: false,
      hasAttachedImages: true,
    });
    const withAlert = resolveCompactHeight({
      showContext: true,
      askMode: true,
      hasVisibleOutput: true,
      hasTranscript: false,
      hasAttachedImages: true,
      hasAlert: true,
    });
    assert.equal(withAlert, withoutAlert + COMPACT_HEIGHT_ALERT_EXTRA);
  });

  it("adds dedicated ticker height when both output and expanded transcript ticker are active", () => {
    const outputOnly = resolveCompactHeight({
      ...BASE_IDLE,
      hasVisibleOutput: true,
    });
    const outputWithTicker = resolveCompactHeight({
      ...BASE_IDLE,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
    });
    const outputWithCollapsedTicker = resolveCompactHeight({
      ...BASE_IDLE,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: true,
    });

    assert.ok(outputWithTicker > outputOnly);
    assert.equal(outputWithTicker - outputOnly, 72);
    assert.ok(outputWithCollapsedTicker > outputOnly);
    assert.ok(outputWithCollapsedTicker < outputWithTicker);
  });

  it("accumulates height cleanly when context drawer and ask composer are toggled alongside ticker and output", () => {
    const base = resolveCompactHeight({
      ...BASE_IDLE,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
    });
    const withContext = resolveCompactHeight({
      ...BASE_IDLE,
      showContext: true,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
    });
    const withContextAndAsk = resolveCompactHeight({
      ...BASE_IDLE,
      showContext: true,
      askMode: true,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
    });
    const withImages = resolveCompactHeight({
      ...BASE_IDLE,
      showContext: true,
      askMode: true,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAttachedImages: true,
    });

    assert.equal(withContext - base, COMPACT_HEIGHT_CONTEXT_EXTRA);
    assert.equal(withContextAndAsk - withContext, 72);
    assert.equal(withImages - withContext, 120);
  });

  it("shrinks height when transcript list is collapsed without output", () => {
    const expanded = resolveCompactHeight({
      ...BASE_IDLE,
      hasTranscript: true,
      transcriptCollapsed: false,
    });
    const collapsed = resolveCompactHeight({
      ...BASE_IDLE,
      hasTranscript: true,
      transcriptCollapsed: true,
    });

    assert.equal(expanded, 280);
    assert.ok(collapsed > COMPACT_HEIGHT_IDLE);
    assert.ok(collapsed < expanded);
  });

  it("adds transcript height allowance when ask composer is open without output", () => {
    const askOnly = resolveCompactHeight({
      ...BASE_IDLE,
      askMode: true,
    });
    const askWithTranscript = resolveCompactHeight({
      ...BASE_IDLE,
      askMode: true,
      hasTranscript: true,
      transcriptCollapsed: false,
    });

    assert.equal(askWithTranscript - askOnly, 72);
  });

  it("adds COMPACT_HEIGHT_UNDO_EXTRA to idle height when hasPendingUndo is true and reverts when false", () => {
    const withUndo = resolveCompactHeight({
      ...BASE_IDLE,
      hasPendingUndo: true,
    });
    const withoutUndo = resolveCompactHeight({
      ...BASE_IDLE,
      hasPendingUndo: false,
    });

    assert.equal(withUndo, COMPACT_HEIGHT_IDLE + COMPACT_HEIGHT_UNDO_EXTRA);
    assert.ok(
      COMPACT_HEIGHT_UNDO_EXTRA >= 66,
      "undo extra height must clear the ~46px toast card plus its 20px bottom-5 offset",
    );
    assert.equal(withoutUndo, COMPACT_HEIGHT_IDLE);
  });

  it("composes COMPACT_HEIGHT_UNDO_EXTRA cleanly with active panels and alerts", () => {
    const basePanels: CompactLayoutState = {
      showContext: true,
      askMode: true,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAttachedImages: true,
      hasAlert: true,
      alertExpanded: false,
    };

    const withoutUndo = resolveCompactHeight(basePanels);
    const withUndo = resolveCompactHeight({
      ...basePanels,
      hasPendingUndo: true,
    });

    assert.equal(withUndo, withoutUndo + COMPACT_HEIGHT_UNDO_EXTRA);
  });

  it("expands idle compact height by COMPACT_HEIGHT_STYLE_TRAY_EXTRA when showStyleTray opens", () => {
    const closed = resolveCompactHeight(BASE_IDLE);
    const open = resolveCompactHeight({
      ...BASE_IDLE,
      showStyleTray: true,
    });

    assert.equal(open, closed + COMPACT_HEIGHT_STYLE_TRAY_EXTRA);
    assert.ok(
      COMPACT_HEIGHT_STYLE_TRAY_EXTRA >= 112,
      "style tray extra height must fit the two-row inline tray without clipping",
    );
  });

  it("adds COMPACT_HEIGHT_STYLE_TRAY_EXTRA cleanly alongside live transcript, output, and alerts", () => {
    const base = resolveCompactHeight({
      ...BASE_IDLE,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAlert: true,
    });
    const withTray = resolveCompactHeight({
      ...BASE_IDLE,
      showStyleTray: true,
      hasVisibleOutput: true,
      hasTranscript: true,
      transcriptCollapsed: false,
      hasAlert: true,
    });

    assert.equal(withTray - base, COMPACT_HEIGHT_STYLE_TRAY_EXTRA);
  });
});

describe("resolveCompactWidth", () => {
  it("accepts all supported compact width presets", () => {
    assert.deepEqual([...COMPACT_WINDOW_WIDTH_PRESETS], [760, 980, 1180]);
    for (const preset of COMPACT_WINDOW_WIDTH_PRESETS) {
      assert.equal(resolveCompactWidth(preset), preset);
    }
  });

  it("falls back to the default 980px width for unknown or omitted values", () => {
    assert.equal(resolveCompactWidth(undefined), COMPACT_WINDOW_WIDTH_DEFAULT);
    assert.equal(resolveCompactWidth(640), COMPACT_WINDOW_WIDTH_DEFAULT);
    assert.equal(resolveCompactWidth(Number.NaN), COMPACT_WINDOW_WIDTH_DEFAULT);
  });
});
