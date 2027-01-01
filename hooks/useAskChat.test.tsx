import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type UseAskChatHandle, useAskChat } from "@/hooks/useAskChat";
import { REFINEMENT_PRESETS } from "@/lib/refinement-presets";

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

describe("useAskChat regeneration and refinement", () => {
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

  it("keeps canRegenerate true after a successful reply and replaces the latest turn cleanly", async () => {
    const replies = ["First answer", "Regenerated answer", "Shorter follow-up"];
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

    let handle: UseAskChatHandle | null = null;
    function Harness() {
      handle = useAskChat();
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    assert.ok(handle);
    assert.equal((handle as UseAskChatHandle).canRegenerate, false);

    await act(async () => {
      await (handle as UseAskChatHandle).send({
        text: "How does Floyd cycle detection work?",
      });
    });

    assert.equal((handle as UseAskChatHandle).canRegenerate, true);
    assert.equal((handle as UseAskChatHandle).messages.length, 2);
    assert.equal((handle as UseAskChatHandle).messages[1].text, "First answer");
    assert.equal((handle as UseAskChatHandle).messages[1].pending, false);

    await act(async () => {
      await (handle as UseAskChatHandle).regenerate();
    });

    // Latest turn should be replaced cleanly without duplicating the user message
    assert.equal((handle as UseAskChatHandle).canRegenerate, true);
    assert.equal((handle as UseAskChatHandle).messages.length, 2);
    assert.equal(
      (handle as UseAskChatHandle).messages[0].text,
      "How does Floyd cycle detection work?",
    );
    assert.equal(
      (handle as UseAskChatHandle).messages[1].text,
      "Regenerated answer",
    );

    // One-tap refinement follow-up appends a new turn
    await act(async () => {
      await (handle as UseAskChatHandle).send({
        text: REFINEMENT_PRESETS[0].askPrompt,
      });
    });

    assert.equal((handle as UseAskChatHandle).messages.length, 4);
    assert.equal(
      (handle as UseAskChatHandle).messages[3].text,
      "Shorter follow-up",
    );
    assert.equal(capturedBodies.length, 3);
  });
});
