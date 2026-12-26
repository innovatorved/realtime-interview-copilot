import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMPACT_HEIGHT_IDLE,
  resolveCompactHeight,
} from "@/hooks/useCompactWindowSize";
import {
  humanizeError,
  humanizeHttpStatus,
  isSettingsRelatedError,
} from "./api-errors";

describe("humanizeHttpStatus & humanizeError scopes", () => {
  it("returns BYOK API key guidance for HTTP 401 and 403 when scope is byok", () => {
    const msg401 = humanizeHttpStatus(401, { scope: "byok" });
    assert.match(msg401, /HTTP 401/i);
    assert.match(msg401, /API key/i);
    assert.match(msg401, /Settings/i);
    assert.doesNotMatch(msg401, /signed out/i);

    const msg403 = humanizeHttpStatus(403, { scope: "byok" });
    assert.match(msg403, /HTTP 403/i);
    assert.match(msg403, /API key|permissions/i);
    assert.match(msg403, /Settings/i);
    assert.doesNotMatch(msg403, /sign in/i);
  });

  it("returns BYOK Base URL and Model guidance for HTTP 404 when scope is byok", () => {
    const msg404 = humanizeHttpStatus(404, { scope: "byok" });
    assert.match(msg404, /HTTP 404/i);
    assert.match(msg404, /Base URL/i);
    assert.match(msg404, /Model/i);
    assert.match(msg404, /Settings/i);
  });

  it("preserves app-scoped sign-out and service-unavailable messages by default", () => {
    assert.equal(
      humanizeHttpStatus(401),
      "You're signed out. Please sign in again.",
    );
    assert.equal(
      humanizeHttpStatus(403),
      "You don't have access. Please sign in again.",
    );
    assert.equal(
      humanizeHttpStatus(404),
      "AI service not available right now. Please try again.",
    );
  });

  it("maps Error objects according to scope in humanizeError", () => {
    const byok401 = humanizeError(new Error("HTTP 401"), { scope: "byok" });
    assert.match(byok401, /API key/i);
    assert.doesNotMatch(byok401, /signed out/i);

    const byok404 = humanizeError(
      new Error("Request failed with status: 404"),
      {
        scope: "byok",
      },
    );
    assert.match(byok404, /Base URL/i);
    assert.match(byok404, /Model/i);

    const app401 = humanizeError(new Error("HTTP 401"));
    assert.equal(app401, "You're signed out. Please sign in again.");

    const providerDetail =
      "AI endpoint or model not found (HTTP 404): The model meta-llama/llama-4-scout does not exist.";
    assert.equal(
      humanizeError(new Error(providerDetail), { scope: "byok" }),
      providerDetail,
    );
  });
});

describe("isSettingsRelatedError", () => {
  it("detects API key, endpoint, model, and HTTP 401/403/404 errors", () => {
    assert.equal(
      isSettingsRelatedError(
        "Transcription API rejected your key (HTTP 401). Check your API key in Settings.",
      ),
      true,
    );
    assert.equal(
      isSettingsRelatedError(
        "AI endpoint or model not found (HTTP 404). Check your Base URL and Model in Settings.",
      ),
      true,
    );
    assert.equal(
      isSettingsRelatedError(
        "Configure your OpenAI-compatible API key, base URL, and model in Settings.",
      ),
      true,
    );
  });

  it("returns false for unrelated transient or app errors", () => {
    assert.equal(
      isSettingsRelatedError("Failed to save note. Please try again."),
      false,
    );
    assert.equal(
      isSettingsRelatedError(
        "Network error — check your connection and try again.",
      ),
      false,
    );
  });
});

describe("resolveCompactHeight with hasTopError", () => {
  const idleBase = {
    showContext: false,
    askMode: false,
    hasVisibleOutput: false,
    hasTranscript: false,
    hasAttachedImages: false,
  };

  it("expands idle compact height when hasTopError is true and returns to idle height when cleared", () => {
    const idleHeight = resolveCompactHeight({
      ...idleBase,
      hasTopError: false,
    });
    assert.equal(idleHeight, COMPACT_HEIGHT_IDLE);

    const errorHeight = resolveCompactHeight({
      ...idleBase,
      hasTopError: true,
    });
    assert.ok(
      errorHeight > COMPACT_HEIGHT_IDLE,
      `expected expanded height > ${COMPACT_HEIGHT_IDLE}, got ${errorHeight}`,
    );

    const restoredHeight = resolveCompactHeight({
      ...idleBase,
      hasTopError: false,
    });
    assert.equal(restoredHeight, COMPACT_HEIGHT_IDLE);
  });

  it("adds top error height on top of visible output height", () => {
    const withoutError = resolveCompactHeight({
      ...idleBase,
      hasVisibleOutput: true,
      hasTopError: false,
    });
    const withError = resolveCompactHeight({
      ...idleBase,
      hasVisibleOutput: true,
      hasTopError: true,
    });
    assert.ok(withError > withoutError);
  });
});
