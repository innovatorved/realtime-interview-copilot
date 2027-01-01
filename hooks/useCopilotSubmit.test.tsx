import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppBackdropProvider } from "@/components/AppBackdropContext";
import {
  CopilotSessionProvider,
  useCopilotSession,
} from "@/components/CopilotSessionProvider";
import { TranscriptionProvider } from "@/components/TranscriptionContext";
import {
  type CopilotSubmitHandle,
  useCopilotSubmit,
} from "@/hooks/useCopilotSubmit";
import { REFINEMENT_PRESETS } from "@/lib/refinement-presets";
import { FLAGS } from "@/lib/types";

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
});
