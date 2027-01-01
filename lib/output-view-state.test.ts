import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveOutputCardViewState,
  resolveOutputPanelViewState,
} from "./output-view-state";
import { FLAGS } from "./types";

describe("resolveOutputCardViewState", () => {
  it("renders empty idle state when not loading and completion is empty", () => {
    assert.deepEqual(
      resolveOutputCardViewState({ completion: "", isLoading: false }),
      { kind: "empty" },
    );
    assert.deepEqual(resolveOutputCardViewState({ completion: "" }), {
      kind: "empty",
    });
  });

  it("renders answer loading state when loading before first token", () => {
    assert.deepEqual(
      resolveOutputCardViewState({
        completion: "",
        isLoading: true,
        isSummary: false,
      }),
      { kind: "loading", label: "Generating answer…" },
    );
  });

  it("renders summary loading state when summarizing before first token", () => {
    assert.deepEqual(
      resolveOutputCardViewState({
        completion: "",
        isLoading: true,
        isSummary: true,
      }),
      { kind: "loading", label: "Generating summary…" },
    );
  });

  it("renders content while streaming once tokens arrive", () => {
    assert.deepEqual(
      resolveOutputCardViewState({
        completion: "First token",
        isLoading: true,
        isSummary: false,
      }),
      { kind: "content" },
    );
  });

  it("renders content when completed", () => {
    assert.deepEqual(
      resolveOutputCardViewState({
        completion: "Complete answer",
        isLoading: false,
      }),
      { kind: "content" },
    );
  });

  it("returns to empty idle state after pre-token abort", () => {
    assert.deepEqual(
      resolveOutputCardViewState({
        completion: "",
        isLoading: false,
        isSummary: false,
      }),
      { kind: "empty" },
    );
  });
});

describe("resolveOutputPanelViewState", () => {
  const baseTranscript = {
    outputMode: "transcript" as const,
    completion: "",
    error: null,
    chatError: null,
    isLoading: false,
    chatIsStreaming: false,
    activeFlag: null,
    hasChatMessages: false,
  };

  it("renders answer loading indicator when loading in transcript mode", () => {
    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        isLoading: true,
        activeFlag: FLAGS.COPILOT,
      }),
      { kind: "loading", label: "Generating answer…" },
    );
  });

  it("renders summary loading indicator when summarizing in transcript mode", () => {
    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        isLoading: true,
        activeFlag: FLAGS.SUMMARIZER,
      }),
      { kind: "loading", label: "Generating summary…" },
    );
  });

  it("renders completion while streaming tokens in transcript mode", () => {
    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        isLoading: true,
        activeFlag: FLAGS.COPILOT,
        completion: "Streaming chunk...",
      }),
      { kind: "completion", inlineError: null },
    );
  });

  it("renders empty on pre-token abort when chat history is empty", () => {
    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        isLoading: false,
        completion: "",
        error: null,
        hasChatMessages: false,
      }),
      { kind: "empty" },
    );
  });

  it("falls back to chat-thread on pre-token abort when chat history exists", () => {
    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        isLoading: false,
        completion: "",
        error: null,
        hasChatMessages: true,
      }),
      { kind: "chat-thread" },
    );
  });

  it("keeps partial completion visible with inlineError when both error and completion are present in transcript mode", () => {
    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        error: "Rate limit exceeded",
        completion: "Partial answer so far",
        isLoading: false,
        hasChatMessages: true,
      }),
      { kind: "completion", inlineError: "Rate limit exceeded" },
    );
  });

  it("returns error view in transcript mode when error is present and completion is empty", () => {
    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        error: "Rate limit exceeded",
        completion: "",
        isLoading: true,
        hasChatMessages: true,
      }),
      { kind: "error", message: "Rate limit exceeded" },
    );

    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        error: "Rate limit exceeded",
        completion: "   ",
        isLoading: false,
        hasChatMessages: false,
      }),
      { kind: "error", message: "Rate limit exceeded" },
    );
  });

  it("handles chat mode states for messages, streaming, idle, and errors", () => {
    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        outputMode: "chat",
        hasChatMessages: true,
        chatError: "Chat failed",
      }),
      { kind: "chat", inlineError: "Chat failed", body: "chat-thread" },
    );

    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        outputMode: "chat",
        hasChatMessages: false,
        chatIsStreaming: true,
      }),
      { kind: "chat", inlineError: null, body: "loading" },
    );

    assert.deepEqual(
      resolveOutputPanelViewState({
        ...baseTranscript,
        outputMode: "chat",
        hasChatMessages: false,
        chatIsStreaming: false,
      }),
      { kind: "chat", inlineError: null, body: "empty" },
    );
  });
});
