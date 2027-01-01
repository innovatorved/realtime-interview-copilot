import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type UseAskChatHandle, useAskChat } from "@/hooks/useAskChat";
import { clearByok, setByok } from "@/lib/byok-local";

function makeSseChunk(content: string): Uint8Array {
  const payload = JSON.stringify({
    choices: [{ delta: { content } }],
  });
  return new TextEncoder().encode(`data: ${payload}\n\n`);
}

function makeSseDone(): Uint8Array {
  return new TextEncoder().encode("data: [DONE]\n\n");
}

describe("useAskChat partial answer preservation & deferred retry", () => {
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

  function mountHook() {
    let latest: UseAskChatHandle | null = null;
    function Harness() {
      latest = useAskChat({ storageKey: "test-ask-chat" });
      return null;
    }
    root = createRoot(container as unknown as Element);
    act(() => {
      root?.render(React.createElement(Harness));
    });
    return {
      get current(): UseAskChatHandle {
        if (!latest) throw new Error("Hook not mounted");
        return latest;
      },
    };
  }

  it("preserves partial assistant text with interrupted: true on mid-stream error", async () => {
    globalThis.fetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(makeSseChunk("First half of the answer"));
          setTimeout(() => {
            controller.error(new TypeError("Failed to fetch"));
          }, 40);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const handle = mountHook();

    await act(async () => {
      await handle.current.send({ text: "Explain Raft consensus" });
    });

    assert.equal(handle.current.messages.length, 2);
    assert.equal(handle.current.messages[0]?.role, "user");
    assert.equal(handle.current.messages[0]?.text, "Explain Raft consensus");
    assert.equal(handle.current.messages[1]?.role, "assistant");
    assert.equal(handle.current.messages[1]?.text, "First half of the answer");
    assert.equal(handle.current.messages[1]?.pending, false);
    assert.equal(handle.current.messages[1]?.interrupted, true);
    assert.ok(handle.current.error);
    assert.equal(handle.current.canRegenerate, true);
  });

  it("removes empty assistant placeholder when error occurs before any tokens arrive", async () => {
    globalThis.fetch = (async () => {
      return new Response("Internal Server Error", { status: 500 });
    }) as unknown as typeof fetch;

    const handle = mountHook();

    await act(async () => {
      await handle.current.send({ text: "Explain Paxos" });
    });

    assert.equal(handle.current.messages.length, 1);
    assert.equal(handle.current.messages[0]?.role, "user");
    assert.equal(handle.current.messages[0]?.text, "Explain Paxos");
    assert.ok(handle.current.error);
    assert.equal(handle.current.canRegenerate, true);
  });

  it("retains partial assistant bubble on Retry until the first new token arrives, then replaces in place and clears interrupted", async () => {
    let callCount = 0;
    let capturedWireBodies: Array<{ messages: Array<{ role: string }> }> = [];
    let releaseSecondStreamFirstToken: (() => void) | null = null;
    let finishSecondStream: (() => void) | null = null;

    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (!String(url).includes("/chat/completions")) {
        return new Response(null, { status: 204 });
      }
      callCount++;
      if (typeof init?.body === "string") {
        capturedWireBodies.push(JSON.parse(init.body));
      }
      if (callCount === 1) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(makeSseChunk("Partial first attempt"));
            setTimeout(() => {
              controller.error(new TypeError("Connection dropped"));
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
          releaseSecondStreamFirstToken = () => {
            controller.enqueue(makeSseChunk("Fresh complete answer"));
          };
          finishSecondStream = () => {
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

    const handle = mountHook();

    await act(async () => {
      await handle.current.send({ text: "What is CAP theorem?" });
    });

    const originalAssistantId = handle.current.messages[1]?.id;
    assert.ok(originalAssistantId);
    assert.equal(handle.current.messages[1]?.text, "Partial first attempt");
    assert.equal(handle.current.messages[1]?.interrupted, true);

    // Start Retry — do not emit tokens yet.
    let retryPromise: Promise<void> | undefined;
    await act(async () => {
      retryPromise = handle.current.regenerate();
      await new Promise((r) => setTimeout(r, 20));
    });

    // Prior partial text must still be visible in the same bubble before first token arrives.
    assert.equal(handle.current.messages.length, 2);
    assert.equal(handle.current.messages[1]?.id, originalAssistantId);
    assert.equal(handle.current.messages[1]?.text, "Partial first attempt");
    assert.equal(handle.current.messages[1]?.pending, true);
    assert.equal(handle.current.error, null);

    // Wire history for retry must end with the user message (not the partial assistant bubble).
    const retryMessages = capturedWireBodies[1]?.messages ?? [];
    assert.equal(retryMessages[retryMessages.length - 1]?.role, "user");

    // Emit the first new token and finish the stream.
    await act(async () => {
      releaseSecondStreamFirstToken?.();
      await new Promise((r) => setTimeout(r, 40));
      finishSecondStream?.();
      await retryPromise;
    });

    assert.equal(handle.current.messages.length, 2);
    assert.equal(handle.current.messages[1]?.id, originalAssistantId);
    assert.equal(handle.current.messages[1]?.text, "Fresh complete answer");
    assert.equal(handle.current.messages[1]?.pending, false);
    assert.equal(handle.current.messages[1]?.interrupted, undefined);
    assert.equal(handle.current.canRegenerate, false);
  });

  it("preserves existing AbortError behavior without marking interrupted or setting error", async () => {
    let abortableStreamStarted = false;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          abortableStreamStarted = true;
          controller.enqueue(makeSseChunk("Stopped intentionally"));
          signal?.addEventListener("abort", () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            controller.error(abortErr);
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const handle = mountHook();

    let sendPromise: Promise<void> | undefined;
    await act(async () => {
      sendPromise = handle.current.send({ text: "Tell me about yourself" });
      await new Promise((r) => setTimeout(r, 50));
    });
    assert.equal(abortableStreamStarted, true);

    await act(async () => {
      handle.current.abort();
      await sendPromise;
    });

    assert.equal(handle.current.error, null);
    assert.equal(handle.current.messages.length, 2);
    assert.equal(handle.current.messages[1]?.text, "Stopped intentionally");
    assert.equal(handle.current.messages[1]?.pending, false);
    assert.equal(handle.current.messages[1]?.interrupted, undefined);
  });
});
