import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMPACT_HEIGHT_ALERT_EXPANDED_EXTRA,
  COMPACT_HEIGHT_ALERT_EXTRA,
  COMPACT_HEIGHT_IDLE,
  type CompactLayoutState,
  resolveCompactHeight,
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
});
