import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OutputPanel } from "@/components/compact/OutputPanel";
import { AlertBanner } from "@/components/shell/AlertBanner";
import { humanizeHttpStatus } from "@/lib/api-errors";
import { FLAGS } from "@/lib/types";

describe("empty-transcript error classification (humanizeHttpStatus)", () => {
  it("returns idle recovery copy when kind is no-input and not listening", () => {
    const idleDefault = humanizeHttpStatus(0, { kind: "no-input" });
    const idleExplicit = humanizeHttpStatus(0, {
      kind: "no-input",
      isListening: false,
    });
    assert.equal(
      idleDefault,
      "No transcript yet. Start listening to capture audio.",
    );
    assert.equal(idleExplicit, idleDefault);
  });

  it("returns silent-live capture copy when kind is no-input and listening", () => {
    const liveCopy = humanizeHttpStatus(0, {
      kind: "no-input",
      isListening: true,
    });
    assert.equal(
      liveCopy,
      "Listening, but no speech captured yet. Check your audio source or wait for speech.",
    );
  });

  it("preserves generic HTTP status messages", () => {
    assert.match(humanizeHttpStatus(429), /Too many requests/i);
    assert.match(humanizeHttpStatus(500), /AI service hiccup/i);
    assert.match(humanizeHttpStatus(401), /signed out/i);
  });
});

describe("AlertBanner warning variant with recovery actions", () => {
  it("renders warning copy, recovery actions, and Dismiss control", () => {
    const html = renderToStaticMarkup(
      React.createElement(AlertBanner, {
        message: humanizeHttpStatus(0, {
          kind: "no-input",
          isListening: false,
        }),
        variant: "warning",
        onDismiss: () => {},
        action: React.createElement(
          React.Fragment,
          null,
          React.createElement("button", { type: "button" }, "Start Listening"),
          React.createElement("button", { type: "button" }, "Check Audio"),
        ),
      }),
    );

    assert.ok(html.includes('role="alert"'));
    assert.ok(
      html.includes("No transcript yet. Start listening to capture audio."),
    );
    assert.ok(html.includes("Start Listening"));
    assert.ok(html.includes("Check Audio"));
    assert.ok(html.includes("Dismiss"));
    assert.ok(html.includes("text-warning"));
  });

  it("renders disabled Start Listening button while connecting or reconnecting", () => {
    const html = renderToStaticMarkup(
      React.createElement(AlertBanner, {
        message: humanizeHttpStatus(0, {
          kind: "no-input",
          isListening: false,
        }),
        variant: "warning",
        onDismiss: () => {},
        action: React.createElement(
          "button",
          { type: "button", disabled: true },
          "Starting…",
        ),
      }),
    );

    assert.ok(html.includes("disabled"));
    assert.ok(html.includes("Starting…"));
  });
});

describe("Compact OutputPanel inline recovery", () => {
  it("renders inline warning row with recovery actions in transcript mode", () => {
    const html = renderToStaticMarkup(
      React.createElement(OutputPanel, {
        outputMode: "transcript",
        chatMessages: [],
        chatError: null,
        chatIsStreaming: false,
        completion: "",
        error: humanizeHttpStatus(0, { kind: "no-input", isListening: false }),
        errorVariant: "warning",
        errorAction: React.createElement(
          React.Fragment,
          null,
          React.createElement("button", { type: "button" }, "Start Listening"),
          React.createElement("button", { type: "button" }, "Check Audio"),
        ),
        activeFlag: null,
        onDismissError: () => {},
      }),
    );

    assert.ok(html.includes('role="alert"'));
    assert.ok(html.includes("text-warning"));
    assert.ok(html.includes("Start Listening"));
    assert.ok(html.includes("Check Audio"));
    assert.ok(html.includes('aria-label="Dismiss warning"'));
  });

  it("keeps chatError styled as destructive error without no-input actions in chat mode", () => {
    const html = renderToStaticMarkup(
      React.createElement(OutputPanel, {
        outputMode: "chat",
        chatMessages: [],
        chatError: "Network error — check your connection and try again.",
        chatIsStreaming: false,
        completion: "",
        error: humanizeHttpStatus(0, { kind: "no-input", isListening: false }),
        errorVariant: "warning",
        errorAction: React.createElement(
          "button",
          { type: "button" },
          "Start Listening",
        ),
        activeFlag: FLAGS.COPILOT,
        onDismissError: () => {},
      }),
    );

    assert.ok(html.includes("Network error"));
    assert.ok(html.includes("text-destructive"));
    assert.ok(!html.includes("Start Listening"));
    assert.ok(html.includes('aria-label="Dismiss error"'));
  });
});
