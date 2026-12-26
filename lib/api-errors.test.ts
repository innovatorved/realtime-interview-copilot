import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatConnectionTestError } from "./api-errors";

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
