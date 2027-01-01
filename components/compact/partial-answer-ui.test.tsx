import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OutputPanel } from "@/components/compact/OutputPanel";
import { OutputCard } from "@/components/copilot/OutputCard";
import { TurnStepper } from "@/components/copilot/TurnStepper";
import { ChatThread } from "@/components/ui/ChatThread";
import { FLAGS } from "@/lib/types";

describe("Partial answer UI states", () => {
  it("ChatThread renders Interrupted badge alongside Copy button for interrupted assistant messages", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChatThread, {
        messages: [
          {
            id: "u1",
            role: "user",
            text: "Explain Raft consensus",
            ts: 1000,
          },
          {
            id: "a1",
            role: "assistant",
            text: "Raft elects a leader using randomized election timeouts",
            ts: 1001,
            pending: false,
            interrupted: true,
          },
        ],
      }),
    );

    assert.ok(html.includes("Raft elects a leader"));
    assert.ok(html.includes("Interrupted"));
    assert.ok(html.includes("Copy"));
  });

  it("ChatThread renders Retrying status while retrying an interrupted assistant message in place", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChatThread, {
        messages: [
          {
            id: "u1",
            role: "user",
            text: "Explain Raft consensus",
            ts: 1000,
          },
          {
            id: "a1",
            role: "assistant",
            text: "Raft elects a leader",
            ts: 1001,
            pending: true,
            interrupted: true,
          },
        ],
      }),
    );

    assert.ok(html.includes("Raft elects a leader"));
    assert.ok(html.includes("Retrying…"));
  });

  it("TurnStepper renders incomplete indicator in compact and standard modes", () => {
    const compactHtml = renderToStaticMarkup(
      React.createElement(TurnStepper, {
        compact: true,
        turnsCount: 2,
        activeTurnIndex: 0,
        canGoPrev: false,
        canGoNext: true,
        onPrev: () => {},
        onNext: () => {},
        isIncomplete: true,
      }),
    );
    assert.ok(compactHtml.includes('aria-label="Partial answer"'));

    const standardHtml = renderToStaticMarkup(
      React.createElement(TurnStepper, {
        turnsCount: 2,
        activeTurnIndex: 0,
        canGoPrev: false,
        canGoNext: true,
        onPrev: () => {},
        onNext: () => {},
        isIncomplete: true,
      }),
    );
    assert.ok(standardHtml.includes("Partial"));
  });

  it("OutputCard renders Regenerating and Interrupted badges cleanly", () => {
    const regeneratingHtml = renderToStaticMarkup(
      React.createElement(OutputCard, {
        onSave: () => true,
        isLoading: true,
        isRegenerating: true,
        turnsCount: 1,
        activeTurnIndex: 0,
        onPrevTurn: () => {},
        onNextTurn: () => {},
      }),
    );
    assert.ok(regeneratingHtml.includes("Regenerating…"));

    const interruptedHtml = renderToStaticMarkup(
      React.createElement(OutputCard, {
        onSave: () => true,
        isInterrupted: true,
        isIncompleteTurn: true,
        turnsCount: 1,
        activeTurnIndex: 0,
        onPrevTurn: () => {},
        onNextTurn: () => {},
      }),
    );
    assert.ok(interruptedHtml.includes("Interrupted"));
    assert.ok(interruptedHtml.includes("Partial"));
  });

  it("OutputPanel renders InlineError and Interrupted badge alongside partial completion in transcript mode", async () => {
    const { Window } = await import("happy-dom");
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");
    const { AppBackdropProvider } = await import(
      "@/components/AppBackdropContext"
    );
    const { TranscriptionProvider } = await import(
      "@/components/TranscriptionContext"
    );
    const { CopilotSessionProvider, useCopilotSession } = await import(
      "@/components/CopilotSessionProvider"
    );

    const happyWindow = new Window({ url: "http://localhost:3000/" });
    const g = globalThis as Record<string, unknown>;
    const saved: Record<string, unknown> = {};
    for (const key of [
      "window",
      "document",
      "HTMLElement",
      "Node",
      "Event",
      "CustomEvent",
      "localStorage",
      "sessionStorage",
      "navigator",
      "IS_REACT_ACT_ENVIRONMENT",
    ]) {
      saved[key] = g[key];
    }
    g.window = happyWindow;
    g.document = happyWindow.document;
    g.HTMLElement = happyWindow.HTMLElement;
    g.Node = happyWindow.Node;
    g.Event = happyWindow.Event;
    g.CustomEvent = happyWindow.CustomEvent;
    g.localStorage = happyWindow.localStorage;
    g.sessionStorage = happyWindow.sessionStorage;
    g.navigator = happyWindow.navigator;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    const rawContainer = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(rawContainer);
    const container = rawContainer as unknown as Element;
    const root = createRoot(container);

    try {
      let setCompletionFn: ((val: string) => void) | null = null;
      function Harness({
        error,
        isRegenerating,
      }: {
        error: string | null;
        isRegenerating: boolean;
      }) {
        const { setCompletion } = useCopilotSession();
        setCompletionFn = setCompletion;
        return React.createElement(OutputPanel, {
          outputMode: "transcript",
          chatMessages: [],
          chatError: null,
          chatIsStreaming: false,
          error,
          activeFlag: FLAGS.COPILOT,
          isLoading: isRegenerating,
          isRegenerating,
          isIncompleteTurn: !isRegenerating,
          focusedQuestion: "How does consistent hashing work?",
          turnsCount: 1,
          activeTurnIndex: 0,
          onPrevTurn: () => {},
          onNextTurn: () => {},
          onRetry: () => {},
          onDismissError: () => {},
        });
      }

      act(() => {
        root.render(
          React.createElement(
            AppBackdropProvider,
            null,
            React.createElement(
              TranscriptionProvider,
              null,
              React.createElement(
                CopilotSessionProvider,
                null,
                React.createElement(Harness, {
                  error: "Stream dropped mid-sentence.",
                  isRegenerating: false,
                }),
              ),
            ),
          ),
        );
      });

      act(() => {
        setCompletionFn?.("Consistent hashing maps keys onto a ring");
      });

      const interruptedHtml = (container as unknown as HTMLElement).innerHTML;
      assert.ok(interruptedHtml.includes("Stream dropped mid-sentence."));
      assert.ok(interruptedHtml.includes("Retry"));
      assert.ok(
        interruptedHtml.includes("Consistent hashing maps keys onto a ring"),
      );
      assert.ok(interruptedHtml.includes("Interrupted"));
      assert.ok(interruptedHtml.includes('aria-label="Partial answer"'));

      // Switching to regenerating keeps the partial markdown visible and shows Regenerating… in the header.
      act(() => {
        root.render(
          React.createElement(
            AppBackdropProvider,
            null,
            React.createElement(
              TranscriptionProvider,
              null,
              React.createElement(
                CopilotSessionProvider,
                null,
                React.createElement(Harness, {
                  error: null,
                  isRegenerating: true,
                }),
              ),
            ),
          ),
        );
      });

      const regeneratingHtml = (container as unknown as HTMLElement).innerHTML;
      assert.ok(
        regeneratingHtml.includes("Consistent hashing maps keys onto a ring"),
      );
      assert.ok(regeneratingHtml.includes("Regenerating…"));
    } finally {
      await act(async () => {
        root.unmount();
      });
      for (const [key, val] of Object.entries(saved)) {
        if (val === undefined) {
          delete g[key];
        } else {
          g[key] = val;
        }
      }
      await happyWindow.close();
    }
  });

  it("OutputPanel renders InlineError and Interrupted badge in chat mode with Copy action", () => {
    const chatHtml = renderToStaticMarkup(
      React.createElement(OutputPanel, {
        outputMode: "chat",
        chatMessages: [
          {
            id: "u1",
            role: "user",
            text: "What is sharding?",
            ts: 1,
          },
          {
            id: "a1",
            role: "assistant",
            text: "Sharding partitions data horizontally",
            ts: 2,
            pending: false,
            interrupted: true,
          },
        ],
        chatError: "Connection dropped mid-stream.",
        chatIsStreaming: false,
        error: null,
        activeFlag: FLAGS.COPILOT,
        onRetry: () => {},
        onDismissError: () => {},
      }),
    );
    assert.ok(chatHtml.includes("Connection dropped mid-stream."));
    assert.ok(chatHtml.includes("Retry"));
    assert.ok(chatHtml.includes("Sharding partitions data horizontally"));
    assert.ok(chatHtml.includes("Interrupted"));
    assert.ok(chatHtml.includes("Copy"));
  });
});
