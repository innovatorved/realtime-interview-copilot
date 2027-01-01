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
import { REFINEMENT_PRESETS } from "@/lib/refinement-presets";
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

const BYOK_STORAGE_KEY = "byok.runtime.v1";

function createSseResponse(text: string): Response {
  const payload = `data: ${JSON.stringify({
    choices: [{ delta: { content: text } }],
  })}\n\ndata: [DONE]\n\n`;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("useCopilotSubmit regeneration and refinement", () => {
  let domWindow: Window;
  let container: HTMLElement;
  let root: Root;
  let origWindow: typeof globalThis.window | undefined;
  let origDocument: typeof globalThis.document | undefined;
  let origLocalStorage: typeof globalThis.localStorage | undefined;
  let origSessionStorage: typeof globalThis.sessionStorage | undefined;
  let origFetch: typeof globalThis.fetch;
  let origActEnv: unknown;

  beforeEach(() => {
    origWindow = globalThis.window;
    origDocument = globalThis.document;
    origLocalStorage = globalThis.localStorage;
    origSessionStorage = globalThis.sessionStorage;
    origFetch = globalThis.fetch;
    origActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown })
      .IS_REACT_ACT_ENVIRONMENT;

    domWindow = new Window({ url: "http://localhost:3000" });
    Object.defineProperty(globalThis, "window", {
      value: domWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: domWindow.document,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: domWindow.localStorage,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      value: domWindow.sessionStorage,
      configurable: true,
      writable: true,
    });
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;

    domWindow.localStorage.setItem(
      BYOK_STORAGE_KEY,
      JSON.stringify({
        openai: {
          token: "sk-test-12345678901234567890",
          baseUrl: "https://api.openai.com/v1",
          modelName: "gpt-4.1-mini",
          maxTokens: 512,
        },
      }),
    );

    const div = domWindow.document.createElement("div");
    domWindow.document.body.appendChild(div);
    container = div as unknown as HTMLElement;
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    globalThis.fetch = origFetch;
    Object.defineProperty(globalThis, "window", {
      value: origWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: origDocument,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      value: origSessionStorage,
      configurable: true,
      writable: true,
    });
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }
    ).IS_REACT_ACT_ENVIRONMENT = origActEnv;
    await domWindow.close();
  });

  it("keeps canRegenerate true after a successful answer, regenerates cleanly, and refines with presets", async () => {
    const replies = [
      "Use Floyd's tortoise and hare pointers.",
      "Fresh answer: use two pointers at 1x and 2x speed.",
      "Time complexity is O(n) and space complexity is O(1).",
    ];
    let callIdx = 0;
    const capturedBodies: string[] = [];

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/chat/completions")) {
        capturedBodies.push(String(init?.body ?? ""));
        const reply = replies[callIdx++] ?? "Fallback";
        return createSseResponse(reply);
      }
      return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch;

    let handle: CopilotSubmitHandle | null = null;
    let sessionTurnsCount = 0;
    let latestFocusedQuestion = "";

    function Harness() {
      const session = useCopilotSession();
      sessionTurnsCount = session.turns.length;
      latestFocusedQuestion = session.focusedQuestion;
      handle = useCopilotSubmit({
        flag: FLAGS.COPILOT,
        bg: "",
        getTranscribedText: () => "",
      });
      return null;
    }

    await act(async () => {
      root.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <CopilotSessionProvider>
              <Harness />
            </CopilotSessionProvider>
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    assert.ok(handle);
    assert.equal((handle as CopilotSubmitHandle).canRegenerate, false);

    await act(async () => {
      await (handle as CopilotSubmitHandle).submitQuestion(
        "How do you detect a cycle in a linked list?",
      );
    });

    assert.equal((handle as CopilotSubmitHandle).canRegenerate, true);
    assert.equal(sessionTurnsCount, 1);
    assert.equal(
      latestFocusedQuestion,
      "How do you detect a cycle in a linked list?",
    );

    await act(async () => {
      await (handle as CopilotSubmitHandle).regenerate();
    });

    assert.equal((handle as CopilotSubmitHandle).canRegenerate, true);
    assert.equal(sessionTurnsCount, 2);

    await act(async () => {
      await (handle as CopilotSubmitHandle).refine(REFINEMENT_PRESETS[1]);
    });

    assert.equal((handle as CopilotSubmitHandle).canRegenerate, true);
    assert.equal(sessionTurnsCount, 3);
    assert.equal(
      latestFocusedQuestion,
      "Complexity: How do you detect a cycle in a linked list?",
    );
    assert.equal(capturedBodies.length, 3);
    assert.match(capturedBodies[2], /time and space complexity/i);
  });

  it("includes interview context from getBg when refining without static bg", async () => {
    const capturedBodies: string[] = [];
    let interviewContext =
      "Resume: Senior Backend Engineer specializing in Rust and Kafka.";

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/chat/completions")) {
        capturedBodies.push(String(init?.body ?? ""));
        return createSseResponse("Refined answer.");
      }
      return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch;

    let handle: CopilotSubmitHandle | null = null;

    function Harness() {
      handle = useCopilotSubmit({
        flag: FLAGS.COPILOT,
        getBg: () => interviewContext,
        getTranscribedText: () => "",
      });
      return null;
    }

    await act(async () => {
      root.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <CopilotSessionProvider>
              <Harness />
            </CopilotSessionProvider>
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    assert.ok(handle);

    await act(async () => {
      await (handle as CopilotSubmitHandle).submitQuestion(
        "How do you design an event-driven pipeline?",
      );
    });

    interviewContext =
      "Updated Notes: Staff Engineer focusing on distributed consensus.";

    await act(async () => {
      await (handle as CopilotSubmitHandle).refine(REFINEMENT_PRESETS[1]);
    });

    await act(async () => {
      await (handle as CopilotSubmitHandle).regenerate();
    });

    assert.equal(capturedBodies.length, 3);
    assert.match(
      capturedBodies[0],
      /Senior Backend Engineer specializing in Rust and Kafka/,
    );
    assert.match(
      capturedBodies[1],
      /Updated Notes: Staff Engineer focusing on distributed consensus/,
    );
    assert.match(
      capturedBodies[2],
      /Updated Notes: Staff Engineer focusing on distributed consensus/,
    );
  });

  it("includes interview context from getBg in copilot fallback regenerate when lastRequestRef is empty", async () => {
    const capturedBodies: string[] = [];
    const interviewContext =
      "Resume: Principal Frontend Engineer specializing in WebGL.";

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/chat/completions")) {
        capturedBodies.push(String(init?.body ?? ""));
        return createSseResponse("Regenerated copilot answer.");
      }
      return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch;

    let handle: CopilotSubmitHandle | null = null;
    let pushCompletedTurn:
      | ReturnType<typeof useCopilotSession>["pushCompletedTurn"]
      | null = null;

    function Harness() {
      const session = useCopilotSession();
      pushCompletedTurn = session.pushCompletedTurn;
      handle = useCopilotSubmit({
        flag: FLAGS.COPILOT,
        getBg: () => interviewContext,
        getTranscribedText: () => "",
      });
      return null;
    }

    await act(async () => {
      root.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <CopilotSessionProvider>
              <Harness />
            </CopilotSessionProvider>
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    assert.ok(handle);
    assert.ok(pushCompletedTurn);

    await act(async () => {
      pushCompletedTurn?.({
        id: "restored-copilot-turn",
        question: "Explain WebGL fragment shaders.",
        answer: "Fragment shaders compute pixel colors on the GPU.",
        createdAt: Date.now(),
        kind: "copilot",
      });
    });

    await act(async () => {
      await (handle as CopilotSubmitHandle).regenerate();
    });

    assert.equal(capturedBodies.length, 1);
    assert.match(
      capturedBodies[0],
      /Principal Frontend Engineer specializing in WebGL/,
    );
    assert.match(capturedBodies[0], /Explain WebGL fragment shaders/);
  });

  it("includes interview context from getBg in summarizer fallback regenerate when lastRequestRef is empty", async () => {
    const capturedBodies: string[] = [];
    const interviewContext =
      "Job Description: Engineering Manager for Payments Platform.";

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/chat/completions")) {
        capturedBodies.push(String(init?.body ?? ""));
        return createSseResponse("Regenerated discussion summary.");
      }
      return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch;

    let handle: CopilotSubmitHandle | null = null;
    let pushCompletedTurn:
      | ReturnType<typeof useCopilotSession>["pushCompletedTurn"]
      | null = null;

    function Harness() {
      const session = useCopilotSession();
      pushCompletedTurn = session.pushCompletedTurn;
      handle = useCopilotSubmit({
        flag: FLAGS.SUMMARIZER,
        getBg: () => interviewContext,
        getTranscribedText: () =>
          "We discussed ledger consistency and idempotency keys.",
      });
      return null;
    }

    await act(async () => {
      root.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <CopilotSessionProvider>
              <Harness />
            </CopilotSessionProvider>
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    assert.ok(handle);
    assert.ok(pushCompletedTurn);

    await act(async () => {
      pushCompletedTurn?.({
        id: "restored-summarizer-turn",
        question: "Discussion Summary",
        answer: "Earlier summary of the interview.",
        createdAt: Date.now(),
        kind: "summarizer",
      });
    });

    await act(async () => {
      await (handle as CopilotSubmitHandle).regenerate();
    });

    assert.equal(capturedBodies.length, 1);
    assert.match(
      capturedBodies[0],
      /Engineering Manager for Payments Platform/,
    );
    assert.match(
      capturedBodies[0],
      /We discussed ledger consistency and idempotency keys/,
    );
  });
});
