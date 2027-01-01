import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppBackdropProvider } from "@/components/AppBackdropContext";
import {
  CopilotSessionProvider,
  useCopilotCompletion,
  useCopilotSession,
} from "@/components/CopilotSessionProvider";
import {
  TranscriptionProvider,
  useTranscriptionActions,
  useTranscriptionData,
} from "@/components/TranscriptionContext";
import {
  type CopilotSubmitHandle,
  useCopilotSubmit,
} from "@/hooks/useCopilotSubmit";
import { clearByok, setByok } from "@/lib/byok-local";
import { FLAGS } from "@/lib/types";

function makeSseChunk(content: string): Uint8Array {
  const payload = JSON.stringify({
    choices: [{ delta: { content } }],
  });
  return new TextEncoder().encode(`data: ${payload}\n\n`);
}

function makeSseDone(): Uint8Array {
  return new TextEncoder().encode("data: [DONE]\n\n");
}

describe("useCopilotSubmit partial turns & deferred retry clearing", () => {
  let happyWindow: Window;
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let originalFetch: typeof globalThis.fetch;
  const savedGlobals: Record<string, unknown> = {};

  beforeEach(async () => {
    happyWindow = new Window({ url: "http://localhost:3000/" });
    const g = globalThis as Record<string, unknown>;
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
      savedGlobals[key] = g[key];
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

    originalFetch = globalThis.fetch;
    await setByok({
      openai: {
        token: "sk-test-12345678901234567890",
        baseUrl: "https://api.openai.com/v1",
        modelName: "gpt-4.1-mini",
      },
    });
    const rawContainer = happyWindow.document.createElement("div");
    happyWindow.document.body.appendChild(rawContainer);
    container = rawContainer as unknown as HTMLElement;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    await clearByok();
    globalThis.fetch = originalFetch;
    const g = globalThis as Record<string, unknown>;
    for (const [key, val] of Object.entries(savedGlobals)) {
      if (val === undefined) {
        delete g[key];
      } else {
        g[key] = val;
      }
    }
    await happyWindow.close();
  });

  function mountHarness() {
    let submitHandle: CopilotSubmitHandle | null = null;
    let completionText = "";
    let turnsSnapshot: ReturnType<typeof useCopilotSession>["turns"] = [];
    let cursorSnapshot = 0;
    let restoreSegmentsFn:
      | ReturnType<typeof useTranscriptionActions>["restoreSegments"]
      | null = null;

    function Inner() {
      const session = useCopilotSession();
      const completion = useCopilotCompletion();
      const { answerCursorIndex } = useTranscriptionData();
      const { restoreSegments } = useTranscriptionActions();
      const handle = useCopilotSubmit({
        flag: FLAGS.COPILOT,
        bg: "",
        getTranscribedText: () => "How does consistent hashing work?",
        surface: "compact",
      });
      submitHandle = handle;
      completionText = completion;
      turnsSnapshot = session.turns;
      cursorSnapshot = answerCursorIndex;
      restoreSegmentsFn = restoreSegments;
      return null;
    }

    root = createRoot(container as unknown as Element);
    act(() => {
      root?.render(
        React.createElement(
          AppBackdropProvider,
          null,
          React.createElement(
            TranscriptionProvider,
            null,
            React.createElement(
              CopilotSessionProvider,
              null,
              React.createElement(Inner),
            ),
          ),
        ),
      );
    });

    return {
      get submit(): CopilotSubmitHandle {
        if (!submitHandle) throw new Error("Not mounted");
        return submitHandle;
      },
      get completion(): string {
        return completionText;
      },
      get turns() {
        return turnsSnapshot;
      },
      get answerCursorIndex() {
        return cursorSnapshot;
      },
      seedTranscript() {
        act(() => {
          restoreSegmentsFn?.(
            [
              {
                id: "seg-1",
                text: "How does consistent hashing work?",
                startTime: 1000,
                endTime: 1500,
                timestamp: "00:01",
                isFinal: true,
                words: [],
              },
            ],
            { answerCursorIndex: 0, hasRestoredTranscript: false },
          );
        });
      },
    };
  }

  it("records partial answer as an incomplete CopilotTurn on stream failure without advancing answerCursorIndex, and defers clearing on Retry", async () => {
    let callCount = 0;
    let emitRetryToken: (() => void) | null = null;
    let finishRetryStream: (() => void) | null = null;

    globalThis.fetch = (async (url: RequestInfo | URL) => {
      if (!String(url).includes("/chat/completions")) {
        return new Response(null, { status: 204 });
      }
      callCount++;
      if (callCount === 1) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              makeSseChunk("Consistent hashing maps keys onto a ring"),
            );
            setTimeout(() => {
              controller.error(new TypeError("Stream dropped"));
            }, 40);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          emitRetryToken = () => {
            controller.enqueue(
              makeSseChunk("Full retry answer about consistent hashing."),
            );
          };
          finishRetryStream = () => {
            controller.enqueue(makeSseDone());
            controller.close();
          };
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const h = mountHarness();
    h.seedTranscript();
    assert.equal(h.answerCursorIndex, 0);

    // 1. Mid-stream failure after tokens arrive.
    await act(async () => {
      await h.submit.generate(FLAGS.COPILOT);
    });

    assert.equal(h.completion, "Consistent hashing maps keys onto a ring");
    assert.ok(h.submit.error);
    assert.equal(h.submit.canRegenerate, true);
    assert.equal(h.submit.isRegenerating, false);
    assert.equal(h.turns.length, 1);
    assert.equal(h.turns[0]?.incomplete, true);
    assert.equal(
      h.turns[0]?.answer,
      "Consistent hashing maps keys onto a ring",
    );
    // Must NOT advance markAnsweredUpTo on failed stream.
    assert.equal(h.answerCursorIndex, 0);

    // 2. Click Retry — prior partial text stays visible until first new token arrives.
    let retryPromise: Promise<void> | undefined;
    await act(async () => {
      retryPromise = h.submit.regenerate();
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.equal(h.submit.isLoading, true);
    assert.equal(h.submit.isRegenerating, true);
    assert.equal(h.completion, "Consistent hashing maps keys onto a ring");

    // 3. First new token arrives -> replaces completion and clears isRegenerating.
    await act(async () => {
      emitRetryToken?.();
      await new Promise((r) => setTimeout(r, 40));
    });

    assert.equal(h.submit.isRegenerating, false);
    assert.equal(h.completion, "Full retry answer about consistent hashing.");

    // 4. Retry completes -> pushes complete turn and advances answerCursorIndex.
    await act(async () => {
      finishRetryStream?.();
      await retryPromise;
    });

    assert.equal(h.turns.length, 2);
    assert.equal(h.turns[1]?.incomplete, undefined);
    assert.equal(
      h.turns[1]?.answer,
      "Full retry answer about consistent hashing.",
    );
    assert.equal(h.answerCursorIndex, 1);
  });
});
