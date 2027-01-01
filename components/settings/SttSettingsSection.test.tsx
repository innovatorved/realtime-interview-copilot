import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import posthog from "posthog-js";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  ByokSetPayload,
  ByokStatus,
  ByokTestSttArgs,
  ByokTestSttResult,
} from "@/electron";
import { clearByokCache, ELECTRON_STORED_TOKEN } from "@/lib/byok-local";
import {
  DG_DEFAULT_BASE,
  DG_DEFAULT_MODEL,
  OAI_DEFAULT_BASE,
  OAI_STT_DEFAULT_MODEL,
} from "./constants";
import { SttSettingsSection } from "./SttSettingsSection";

const GLOBAL_KEYS = [
  "window",
  "document",
  "location",
  "navigator",
  "HTMLElement",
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
  "NodeFilter",
  "localStorage",
  "sessionStorage",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

type AnalyticsCall = {
  event: string;
  properties?: Record<string, unknown>;
};

function makeStatus(overrides: Partial<ByokStatus> = {}): ByokStatus {
  return {
    encryptionAvailable: true,
    sttProvider: "openai",
    openai: null,
    llmProviders: [],
    activeLlmProviderId: null,
    openaiStt: null,
    deepgram: null,
    ...overrides,
  };
}

function findButtonByText(
  container: HTMLElement,
  text: string,
): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find(
    (btn) => btn.textContent?.trim() === text,
  );
}

function findTabByText(
  container: HTMLElement,
  text: string,
): HTMLButtonElement | undefined {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  ).find((tab) => tab.textContent?.includes(text));
}

describe("SttSettingsSection", () => {
  let domWindow: Window;
  let savedGlobals: Map<string, PropertyDescriptor | undefined>;
  let root: Root | null = null;
  let container: HTMLDivElement;
  let originalCapture: typeof posthog.capture;
  let analyticsCalls: AnalyticsCall[];

  function installDom(electronByok?: {
    getStatus?: () => Promise<ByokStatus>;
    set?: (
      partial: ByokSetPayload,
    ) => Promise<
      { ok: true; status: ByokStatus } | { ok: false; error: string }
    >;
    testStt?: (args: ByokTestSttArgs) => Promise<ByokTestSttResult>;
  }) {
    domWindow = new Window({ url: "http://localhost:3000/" });
    if (electronByok) {
      (domWindow as unknown as { electronAPI: unknown }).electronAPI = {
        byok: {
          getStatus: electronByok.getStatus ?? (async () => makeStatus()),
          set:
            electronByok.set ??
            (async () => ({ ok: true as const, status: makeStatus() })),
          clear: async () => ({ ok: true as const }),
          testStt: electronByok.testStt,
        },
      };
    }

    const assignGlobal = (key: string, value: unknown) => {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    };

    assignGlobal("window", domWindow);
    assignGlobal("document", domWindow.document);
    assignGlobal("location", domWindow.location);
    assignGlobal("navigator", domWindow.navigator);
    assignGlobal("HTMLElement", domWindow.HTMLElement);
    assignGlobal("Element", domWindow.Element);
    assignGlobal("Node", domWindow.Node);
    assignGlobal("Document", domWindow.Document);
    assignGlobal("EventTarget", domWindow.EventTarget);
    assignGlobal("Event", domWindow.Event);
    assignGlobal("KeyboardEvent", domWindow.KeyboardEvent);
    assignGlobal("MouseEvent", domWindow.MouseEvent);
    assignGlobal(
      "PointerEvent",
      domWindow.PointerEvent ?? domWindow.MouseEvent,
    );
    assignGlobal("FocusEvent", domWindow.FocusEvent);
    assignGlobal("CustomEvent", domWindow.CustomEvent);
    assignGlobal("MutationObserver", domWindow.MutationObserver);
    assignGlobal("NodeFilter", domWindow.NodeFilter);
    assignGlobal("localStorage", domWindow.localStorage);
    assignGlobal("sessionStorage", domWindow.sessionStorage);
    assignGlobal(
      "getComputedStyle",
      domWindow.getComputedStyle.bind(domWindow),
    );
    assignGlobal(
      "requestAnimationFrame",
      domWindow.requestAnimationFrame.bind(domWindow),
    );
    assignGlobal(
      "cancelAnimationFrame",
      domWindow.cancelAnimationFrame.bind(domWindow),
    );
    assignGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    const rawContainer = domWindow.document.createElement("div");
    domWindow.document.body.appendChild(rawContainer);
    container = rawContainer as unknown as HTMLDivElement;
    root = createRoot(container);
  }

  async function renderSection(props: {
    status: ByokStatus | null;
    onStatusChange?: (status: ByokStatus) => void;
    onError?: (message: string | null) => void;
    onInfo?: (message: string | null) => void;
  }) {
    await act(async () => {
      root?.render(
        <SttSettingsSection
          status={props.status}
          onStatusChange={props.onStatusChange ?? (() => {})}
          onError={props.onError ?? (() => {})}
          onInfo={props.onInfo ?? (() => {})}
        />,
      );
      await Promise.resolve();
    });
  }

  async function clickButton(btn: HTMLButtonElement | undefined) {
    assert.ok(btn, "Expected button to exist");
    await act(async () => {
      btn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  beforeEach(() => {
    savedGlobals = new Map();
    for (const key of GLOBAL_KEYS) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    clearByokCache();
    analyticsCalls = [];
    originalCapture = posthog.capture;
    posthog.capture = ((
      event: string,
      properties?: Record<string, unknown>,
    ) => {
      analyticsCalls.push({ event, properties });
      return undefined;
    }) as typeof posthog.capture;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    clearByokCache();
    posthog.capture = originalCapture;
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  it("shows OpenAI missing-token alerts for both useLlmKey=true and useLlmKey=false", async () => {
    let testSttCalled = false;
    installDom({
      testStt: async () => {
        testSttCalled = true;
        return { ok: true, message: "OK" };
      },
    });

    await renderSection({ status: makeStatus() });

    await clickButton(findButtonByText(container, "Test Connection"));

    let alert = container.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.equal(
      alert.textContent,
      "Save an AI Provider key first, or enter a separate OpenAI STT key.",
    );
    assert.equal(testSttCalled, false);
    assert.equal(analyticsCalls.length, 0);

    // Uncheck "Use same OpenAI API key & Base URL as AI Provider"
    const checkbox =
      container.querySelector<HTMLInputElement>("#oai-stt-reuse-llm");
    assert.ok(checkbox);
    await act(async () => {
      checkbox.click();
      await Promise.resolve();
    });

    await clickButton(findButtonByText(container, "Test Connection"));

    alert = container.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.equal(
      alert.textContent,
      "Enter or save an OpenAI STT API key before testing.",
    );
    assert.equal(testSttCalled, false);
    assert.equal(analyticsCalls.length, 0);
  });

  it("tests OpenAI STT with useLlmKey=true, sends ELECTRON_STORED_TOKEN, tracks analytics, and renders role=status", async () => {
    const receivedArgs: ByokTestSttArgs[] = [];
    const status = makeStatus({
      openai: {
        baseUrl: "https://custom.openai.example/v1",
        host: "custom.openai.example",
        modelName: "gpt-4o",
        tokenLast4: "1234",
      },
      openaiStt: {
        useLlmKey: true,
        baseUrl: "https://custom.openai.example/v1",
        host: "custom.openai.example",
        model: "gpt-4o-transcribe",
        effectiveKeyConfigured: true,
      },
    });
    installDom({
      getStatus: async () => status,
      testStt: async (args) => {
        receivedArgs.push(args);
        return { ok: true, latencyMs: 42, message: "Connected (42ms)" };
      },
    });

    await renderSection({ status });
    await clickButton(findButtonByText(container, "Test Connection"));

    assert.equal(receivedArgs.length, 1);
    assert.deepEqual(receivedArgs[0], {
      provider: "openai",
      baseUrl: "https://custom.openai.example/v1",
      apiKey: ELECTRON_STORED_TOKEN,
      model: "gpt-4o-transcribe",
      useLlmKey: true,
    });

    assert.equal(analyticsCalls.length, 1);
    assert.deepEqual(analyticsCalls[0], {
      event: "byok_connection_tested",
      properties: {
        category: "stt",
        provider: "openai",
        model: "gpt-4o-transcribe",
        ok: true,
        latency_ms: 42,
      },
    });

    const statusBanner = container.querySelector('[role="status"]');
    assert.ok(statusBanner);
    assert.equal(statusBanner.textContent, "Connected · 42ms");
    assert.equal(container.querySelector('[role="alert"]'), null);
  });

  it("tests OpenAI STT with separate saved key, formats OK without latencyMs, and scrubs secret on failure", async () => {
    const receivedArgs: ByokTestSttArgs[] = [];
    let callCount = 0;
    const status = makeStatus({
      openaiStt: {
        useLlmKey: false,
        baseUrl: "https://stt.example.com/v1",
        host: "stt.example.com",
        model: OAI_STT_DEFAULT_MODEL,
        tokenLast4: "9999",
        effectiveKeyConfigured: true,
      },
    });
    installDom({
      getStatus: async () => status,
      testStt: async (args) => {
        receivedArgs.push(args);
        callCount += 1;
        if (callCount === 1) {
          return { ok: true, message: "Connected" };
        }
        return {
          ok: false,
          message: "Unauthorized for sk-secret1234567890abcdefghij",
        };
      },
    });

    await renderSection({ status });

    await clickButton(findButtonByText(container, "Test Connection"));
    assert.deepEqual(receivedArgs[0], {
      provider: "openai",
      baseUrl: "https://stt.example.com/v1",
      apiKey: ELECTRON_STORED_TOKEN,
      model: OAI_STT_DEFAULT_MODEL,
      useLlmKey: false,
    });
    const statusBanner = container.querySelector('[role="status"]');
    assert.ok(statusBanner);
    assert.equal(statusBanner.textContent, "Connected · OK");

    await clickButton(findButtonByText(container, "Test Connection"));
    const alertBanner = container.querySelector('[role="alert"]');
    assert.ok(alertBanner);
    assert.ok(
      !alertBanner.textContent?.includes("sk-secret1234567890abcdefghij"),
      "Secret token must be scrubbed from error banner",
    );
    assert.equal(analyticsCalls.length, 2);
    assert.equal(analyticsCalls[1].properties?.ok, false);
  });

  it("tests Deepgram missing token, omits useLlmKey, falls back to DG_DEFAULT_MODEL in analytics, and renders status/alert banners", async () => {
    const receivedArgs: ByokTestSttArgs[] = [];
    installDom({
      testStt: async (args) => {
        receivedArgs.push(args);
        return { ok: true, latencyMs: 75, message: "Connected (75ms)" };
      },
    });

    await renderSection({ status: makeStatus() });
    await clickButton(findTabByText(container, "Deepgram"));

    // Missing token
    await clickButton(findButtonByText(container, "Test Connection"));
    const missingAlert = container.querySelector('[role="alert"]');
    assert.ok(missingAlert);
    assert.equal(
      missingAlert.textContent,
      "Enter or save a Deepgram API key before testing.",
    );
    assert.equal(receivedArgs.length, 0);

    // Re-render with saved Deepgram status and custom empty model -> fallback to DG_DEFAULT_MODEL
    const dgStatus = makeStatus({
      sttProvider: "deepgram",
      deepgram: {
        baseUrl: DG_DEFAULT_BASE,
        host: "api.deepgram.com",
        model: "nova-3",
        language: "en-US",
        tokenLast4: "5678",
      },
    });
    clearByokCache();
    await renderSection({ status: dgStatus });

    // Select "__custom__" model with empty input so resolvedDgModel() returns undefined
    const modelSelect = container.querySelector<HTMLSelectElement>("#dg-model");
    assert.ok(modelSelect);
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        domWindow.HTMLSelectElement.prototype,
        "value",
      )?.set;
      valueSetter?.call(modelSelect, "__custom__");
      modelSelect.dispatchEvent(
        new domWindow.Event("change", { bubbles: true }) as unknown as Event,
      );
      await Promise.resolve();
    });

    await clickButton(findButtonByText(container, "Test Connection"));

    assert.equal(receivedArgs.length, 1);
    assert.equal(receivedArgs[0].provider, "deepgram");
    assert.equal(receivedArgs[0].baseUrl, DG_DEFAULT_BASE);
    assert.equal(receivedArgs[0].apiKey, ELECTRON_STORED_TOKEN);
    assert.equal(receivedArgs[0].model, undefined);
    assert.equal(
      receivedArgs[0].useLlmKey,
      undefined,
      "Deepgram testSttConnection call must omit useLlmKey",
    );

    assert.equal(analyticsCalls.length, 1);
    assert.deepEqual(analyticsCalls[0], {
      event: "byok_connection_tested",
      properties: {
        category: "stt",
        provider: "deepgram",
        model: DG_DEFAULT_MODEL,
        ok: true,
        latency_ms: 75,
      },
    });

    const statusBanner = container.querySelector('[role="status"]');
    assert.ok(statusBanner);
    assert.equal(statusBanner.textContent, "Connected · 75ms");
  });

  it("controls Set Active button visibility and switches active provider on both tabs", async () => {
    const setPayloads: ByokSetPayload[] = [];
    const infos: Array<string | null> = [];
    const statusUpdates: ByokStatus[] = [];

    const bothConfiguredDeepgramActive = makeStatus({
      sttProvider: "deepgram",
      openai: {
        baseUrl: OAI_DEFAULT_BASE,
        host: "api.openai.com",
        modelName: "gpt-4o",
        tokenLast4: "1111",
      },
      openaiStt: {
        useLlmKey: true,
        baseUrl: OAI_DEFAULT_BASE,
        host: "api.openai.com",
        model: OAI_STT_DEFAULT_MODEL,
        effectiveKeyConfigured: true,
      },
      deepgram: {
        baseUrl: DG_DEFAULT_BASE,
        host: "api.deepgram.com",
        model: "nova-3",
        language: "en-US",
        tokenLast4: "2222",
      },
    });

    installDom({
      getStatus: async () => bothConfiguredDeepgramActive,
      set: async (partial) => {
        setPayloads.push(partial);
        return {
          ok: true,
          status: {
            ...bothConfiguredDeepgramActive,
            sttProvider: partial.sttProvider ?? "deepgram",
          },
        };
      },
    });

    await renderSection({
      status: bothConfiguredDeepgramActive,
      onInfo: (m) => infos.push(m),
      onStatusChange: (s) => statusUpdates.push(s),
    });

    // Initial tab is Deepgram (active) -> Set Active must be hidden
    assert.equal(findButtonByText(container, "Set Active"), undefined);

    // Switch to OpenAI tab -> Set Active must be visible
    await clickButton(findTabByText(container, "OpenAI / Compatible"));
    const setOpenAiActive = findButtonByText(container, "Set Active");
    assert.ok(setOpenAiActive);
    await clickButton(setOpenAiActive);

    assert.deepEqual(setPayloads, [{ sttProvider: "openai" }]);
    assert.equal(
      infos.at(-1),
      "Active Speech-to-Text provider switched to OpenAI / Compatible.",
    );
    assert.equal(statusUpdates.length, 1);

    // Re-render with OpenAI active -> OpenAI hides Set Active, Deepgram shows it
    await renderSection({
      status: { ...bothConfiguredDeepgramActive, sttProvider: "openai" },
      onInfo: (m) => infos.push(m),
      onStatusChange: (s) => statusUpdates.push(s),
    });
    assert.equal(findButtonByText(container, "Set Active"), undefined);

    await clickButton(findTabByText(container, "Deepgram"));
    const setDeepgramActive = findButtonByText(container, "Set Active");
    assert.ok(setDeepgramActive);
    await clickButton(setDeepgramActive);

    assert.deepEqual(setPayloads.at(-1), { sttProvider: "deepgram" });
    assert.equal(
      infos.at(-1),
      "Active Speech-to-Text provider switched to Deepgram.",
    );
  });

  it("enforces two-step Remove confirmation copy and visibility guards for OpenAI and Deepgram", async () => {
    const setPayloads: ByokSetPayload[] = [];
    const infos: Array<string | null> = [];

    const openAiUsingLlmKey = makeStatus({
      sttProvider: "openai",
      openaiStt: {
        useLlmKey: true,
        baseUrl: OAI_DEFAULT_BASE,
        host: "api.openai.com",
        model: OAI_STT_DEFAULT_MODEL,
        effectiveKeyConfigured: true,
      },
      deepgram: {
        baseUrl: DG_DEFAULT_BASE,
        host: "api.deepgram.com",
        model: "nova-3",
        language: "en-US",
        tokenLast4: "4444",
      },
    });

    installDom({
      set: async (partial) => {
        setPayloads.push(partial);
        return { ok: true, status: makeStatus() };
      },
    });

    await renderSection({
      status: openAiUsingLlmKey,
      onInfo: (m) => infos.push(m),
    });

    // OpenAI reusing LLM key must NOT show "Remove separate key"
    assert.equal(findButtonByText(container, "Remove separate key"), undefined);

    // Re-render with separate OpenAI STT key -> shows "Remove separate key"
    const openAiSeparateKey = makeStatus({
      ...openAiUsingLlmKey,
      openaiStt: {
        useLlmKey: false,
        baseUrl: "https://stt.example.com/v1",
        host: "stt.example.com",
        model: OAI_STT_DEFAULT_MODEL,
        tokenLast4: "3333",
        effectiveKeyConfigured: true,
      },
    });
    await renderSection({
      status: openAiSeparateKey,
      onInfo: (m) => infos.push(m),
    });

    const removeSeparateBtn = findButtonByText(
      container,
      "Remove separate key",
    );
    assert.ok(removeSeparateBtn);
    await clickButton(removeSeparateBtn);

    assert.ok(findButtonByText(container, "Confirm remove"));
    const cancelOpenAi = findButtonByText(container, "Cancel");
    assert.ok(cancelOpenAi);
    await clickButton(cancelOpenAi);

    // Cancel returns to initial button
    assert.ok(findButtonByText(container, "Remove separate key"));
    assert.equal(findButtonByText(container, "Confirm remove"), undefined);

    // Confirm remove calls setByok({ openaiStt: null })
    await clickButton(findButtonByText(container, "Remove separate key"));
    await clickButton(findButtonByText(container, "Confirm remove"));
    assert.deepEqual(setPayloads, [{ openaiStt: null }]);
    assert.equal(
      infos.at(-1),
      "Separate OpenAI Speech-to-Text configuration removed.",
    );

    // Switch to Deepgram tab -> shows "Remove"
    await clickButton(findTabByText(container, "Deepgram"));
    assert.equal(findButtonByText(container, "Remove separate key"), undefined);
    const removeDgBtn = findButtonByText(container, "Remove");
    assert.ok(removeDgBtn);
    await clickButton(removeDgBtn);

    assert.ok(findButtonByText(container, "Confirm remove"));
    await clickButton(findButtonByText(container, "Cancel"));
    assert.ok(findButtonByText(container, "Remove"));

    await clickButton(findButtonByText(container, "Remove"));
    await clickButton(findButtonByText(container, "Confirm remove"));
    assert.deepEqual(setPayloads.at(-1), { deepgram: null });
    assert.equal(infos.at(-1), "Deepgram settings removed.");
  });
});
