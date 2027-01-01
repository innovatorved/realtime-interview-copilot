import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  USAGE_RATES_STORAGE_KEY,
  type UsageMeResponse,
} from "@/lib/usage-cost";

const GLOBAL_KEYS = [
  "window",
  "document",
  "location",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLIFrameElement",
  "Element",
  "Node",
  "Document",
  "EventTarget",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "FocusEvent",
  "CustomEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "NodeFilter",
] as const;

function makeSampleResponse(
  windowKey: "24h" | "7d" | "30d" | "90d" = "30d",
): UsageMeResponse {
  const now = Date.now();
  const windowMsMap = {
    "24h": 86_400_000,
    "7d": 7 * 86_400_000,
    "30d": 30 * 86_400_000,
    "90d": 90 * 86_400_000,
  };
  const windowMs = windowMsMap[windowKey];
  return {
    window: windowKey,
    since: new Date(now - windowMs).toISOString(),
    bucketSeconds: Math.max(60, Math.floor(windowMs / 1000 / 30)),
    audioSeconds: 3120,
    totals: {
      events: 144,
      completions: 142,
      sttSessions: 2,
      promptChars: 4_000_000,
      responseChars: 1_200_000,
      durationMs: 3_200_000,
      audioSeconds: 3120,
      errors: 2,
    },
    perAction: [
      {
        action: "completion",
        events: 142,
        promptChars: 4_000_000,
        responseChars: 1_200_000,
        durationMs: 80_000,
        errors: 2,
      },
      {
        action: "stt_session",
        events: 2,
        promptChars: 0,
        responseChars: 0,
        durationMs: 3_120_000,
        errors: 0,
      },
    ],
    providerSplit: {
      llm: { openai: 94, openaiCompatible: 48 },
      stt: { openai: 0, deepgram: 2 },
    },
    perModel: [
      {
        model: "gpt-6-luna",
        action: "completion",
        provider: "openai",
        host: "api.openai.com",
        events: 94,
        promptChars: 2_000_000,
        responseChars: 800_000,
        audioSeconds: 0,
        errors: 1,
      },
      {
        model: "nova-3",
        action: "stt_session",
        provider: "deepgram",
        host: "api.deepgram.com",
        events: 2,
        promptChars: 0,
        responseChars: 0,
        audioSeconds: 3120,
        errors: 0,
      },
      {
        model: "qwen2.5-coder",
        action: "completion",
        provider: "openai_compatible",
        host: "localhost:11434",
        events: 12,
        promptChars: 1_000_000,
        responseChars: 400_000,
        audioSeconds: 0,
        errors: 0,
      },
    ],
    timeseries: [
      {
        bucket: 0,
        events: 10,
        completions: 9,
        promptChars: 200_000,
        responseChars: 80_000,
        durationMs: 5000,
        audioSeconds: 600,
        errors: 0,
      },
      {
        bucket: 10,
        events: 20,
        completions: 19,
        promptChars: 400_000,
        responseChars: 160_000,
        durationMs: 9000,
        audioSeconds: 1200,
        errors: 1,
      },
    ],
  };
}

describe("UsageSettingsSection", () => {
  let happyWindow: Window | null = null;
  let savedGlobals: Record<string, unknown> = {};
  let origFetch: typeof globalThis.fetch;
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  beforeEach(() => {
    origFetch = globalThis.fetch;
    happyWindow = new Window({ url: "http://localhost:3000/" });
    savedGlobals = {};
    for (const key of GLOBAL_KEYS) {
      savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
      const val =
        key === "window"
          ? happyWindow
          : (happyWindow as unknown as Record<string, unknown>)[key];
      Object.defineProperty(globalThis, key, {
        value: val,
        configurable: true,
        writable: true,
      });
    }
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;

    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    if (container?.parentNode) {
      container.parentNode.removeChild(container);
    }
    container = null;
    globalThis.fetch = origFetch;
    if (happyWindow) {
      await happyWindow.happyDOM.close();
      happyWindow = null;
    }
    for (const key of GLOBAL_KEYS) {
      Object.defineProperty(globalThis, key, {
        value: savedGlobals[key],
        configurable: true,
        writable: true,
      });
    }
  });

  async function flushMicrotasks() {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }

  it("loads 30d usage summary, switches windows without reload, and renders estimate disclaimer", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      const win = url.includes("window=7d") ? "7d" : "30d";
      const payload = makeSampleResponse(win);
      if (win === "7d") {
        payload.totals.completions = 41;
        payload.audioSeconds = 1140;
        payload.totals.audioSeconds = 1140;
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const { UsageSettingsSection } = await import("./UsageSettingsSection");

    await act(async () => {
      root = createRoot(container!);
      root.render(React.createElement(UsageSettingsSection, { status: null }));
    });
    await flushMicrotasks();

    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0].includes("/api/usage/me?window=30d"));
    assert.equal(
      container!.querySelector("[data-testid='metric-completions']")
        ?.textContent,
      "142",
    );
    assert.equal(
      container!.querySelector("[data-testid='metric-audio']")?.textContent,
      "52 min",
    );
    assert.equal(
      container!.querySelector("[data-testid='metric-errors']")?.textContent,
      "2",
    );
    assert.ok(container!.textContent?.includes("gpt-6-luna"));
    assert.ok(container!.textContent?.includes("Ollama Local"));
    assert.ok(
      container!.textContent?.includes(
        "Actual provider invoices are authoritative",
      ),
    );

    // Switch to 7d window
    const tab7d = Array.from(
      container!.querySelectorAll("button[role='tab']"),
    ).find((b) => b.textContent?.trim() === "7d") as
      | HTMLButtonElement
      | undefined;
    assert.ok(tab7d);

    await act(async () => {
      tab7d.click();
    });
    await flushMicrotasks();

    assert.equal(requestedUrls.length, 2);
    assert.ok(requestedUrls[1].includes("/api/usage/me?window=7d"));
    assert.equal(
      container!.querySelector("[data-testid='metric-completions']")
        ?.textContent,
      "41",
    );
    assert.equal(
      container!.querySelector("[data-testid='metric-audio']")?.textContent,
      "19 min",
    );
  });

  it("renders empty state when user has zero recorded events", async () => {
    const emptyPayload: UsageMeResponse = {
      window: "30d",
      since: new Date(Date.now() - 30 * 86_400_000).toISOString(),
      bucketSeconds: 86_400,
      audioSeconds: 0,
      totals: {
        events: 0,
        completions: 0,
        sttSessions: 0,
        promptChars: 0,
        responseChars: 0,
        durationMs: 0,
        audioSeconds: 0,
        errors: 0,
      },
      perAction: [],
      providerSplit: {
        llm: { openai: 0, openaiCompatible: 0 },
        stt: { openai: 0, deepgram: 0 },
      },
      perModel: [],
      timeseries: [],
    };

    globalThis.fetch = (async () =>
      new Response(JSON.stringify(emptyPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    const { UsageSettingsSection } = await import("./UsageSettingsSection");

    await act(async () => {
      root = createRoot(container!);
      root.render(React.createElement(UsageSettingsSection, { status: null }));
    });
    await flushMicrotasks();

    assert.ok(
      container!.textContent?.includes("No usage recorded for this window"),
    );
    assert.ok(
      container!.textContent?.includes(
        "after your first AI completion or transcription session",
      ),
    );
  });

  it("renders retryable error state on API failure and recovers on Retry", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: "Service unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(makeSampleResponse("30d")), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const { UsageSettingsSection } = await import("./UsageSettingsSection");

    await act(async () => {
      root = createRoot(container!);
      root.render(React.createElement(UsageSettingsSection, { status: null }));
    });
    await flushMicrotasks();

    const alert = container!.querySelector("[role='alert']");
    assert.ok(alert);
    assert.ok(alert.textContent?.includes("Service unavailable"));

    const retryBtn = Array.from(container!.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Retry",
    ) as HTMLButtonElement | undefined;
    assert.ok(retryBtn);

    await act(async () => {
      retryBtn.click();
    });
    await flushMicrotasks();

    assert.equal(calls, 2);
    assert.equal(container!.querySelector("[role='alert']"), null);
    assert.equal(
      container!.querySelector("[data-testid='metric-completions']")
        ?.textContent,
      "142",
    );
  });

  it("updates spend immediately when editing rates and persists to localStorage", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(makeSampleResponse("30d")), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    const { UsageSettingsSection } = await import("./UsageSettingsSection");

    await act(async () => {
      root = createRoot(container!);
      root.render(React.createElement(UsageSettingsSection, { status: null }));
    });
    await flushMicrotasks();

    const initialSpend = container!.querySelector(
      "[data-testid='metric-spend']",
    )?.textContent;
    assert.ok(initialSpend);

    const editRatesBtn = Array.from(container!.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("Edit rates"),
    ) as HTMLButtonElement | undefined;
    assert.ok(editRatesBtn);

    await act(async () => {
      editRatesBtn.click();
    });
    await flushMicrotasks();

    // Find the Ollama input rate field (initially 0) and set it to 10.0
    const ollamaInput = document.querySelector(
      "input[id*='qwen2.5-coder'][id*='rate-in']",
    ) as HTMLInputElement | null;
    assert.ok(ollamaInput);
    assert.equal(ollamaInput.value, "0");

    await act(async () => {
      const reactPropsKey = Object.keys(ollamaInput).find((k) =>
        k.startsWith("__reactProps$"),
      );
      assert.ok(reactPropsKey, "Expected React props on rate input");
      const props = (
        ollamaInput as unknown as Record<
          string,
          { onChange?: (e: { target: { value: string } }) => void }
        >
      )[reactPropsKey];
      assert.equal(typeof props?.onChange, "function");
      props.onChange?.({ target: { value: "10" } });
    });
    await flushMicrotasks();

    const updatedSpend = container!.querySelector(
      "[data-testid='metric-spend']",
    )?.textContent;
    assert.notEqual(updatedSpend, initialSpend);
    assert.ok(localStorage.getItem(USAGE_RATES_STORAGE_KEY)?.includes("10"));
  });
});
