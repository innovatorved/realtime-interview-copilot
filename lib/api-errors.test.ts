import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMPACT_HEIGHT_IDLE,
  resolveCompactHeight,
} from "@/hooks/useCompactWindowSize";
import {
  formatConnectionTestError,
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

describe("formatConnectionTestError", () => {
  it("maps 401 to an invalid API key message and keeps scrubbed raw details", () => {
    const res = formatConnectionTestError({
      status: 401,
      statusText: "Unauthorized",
      body: '{"error":{"message":"Incorrect API key provided: sk-1234567890abcdef1234567890"}}',
    });
    assert.match(res.message, /Invalid API key/i);
    assert.ok(res.technicalDetails);
    assert.match(res.technicalDetails, /HTTP 401 Unauthorized/);
    assert.doesNotMatch(res.technicalDetails, /sk-1234567890abcdef1234567890/);
  });

  it("maps 403, 404, 429, and 5xx statuses to plain-language recovery messages", () => {
    assert.match(
      formatConnectionTestError({ status: 403 }).message,
      /Access denied/i,
    );
    assert.match(
      formatConnectionTestError({ status: 404 }).message,
      /Endpoint or model not found/i,
    );
    assert.match(
      formatConnectionTestError({ status: 429 }).message,
      /Rate limit/i,
    );
    assert.match(
      formatConnectionTestError({ status: 503 }).message,
      /temporarily unavailable/i,
    );
  });

  it("maps AbortError and timeout strings to a timeout recovery message", () => {
    const abortErr = new Error("The operation was aborted.");
    abortErr.name = "AbortError";
    const res = formatConnectionTestError({ err: abortErr, isTimeout: true });
    assert.match(res.message, /timed out/i);
    assert.ok(res.technicalDetails);
  });

  it("maps network fetch failures to an unreachable endpoint message", () => {
    const res = formatConnectionTestError({
      err: new TypeError("Failed to fetch"),
    });
    assert.match(res.message, /Couldn't reach the endpoint/i);
    assert.equal(res.technicalDetails, "Failed to fetch");
  });

  it("extracts status codes from Electron IPC error messages and scrubs secrets", () => {
    const res = formatConnectionTestError({
      rawMessage:
        "HTTP 401: Invalid token Bearer gsk_supersecretkey1234567890abcdef",
    });
    assert.match(res.message, /Invalid API key/i);
    assert.ok(res.technicalDetails);
    assert.doesNotMatch(
      res.technicalDetails,
      /gsk_supersecretkey1234567890abcdef/,
    );
  });
});
