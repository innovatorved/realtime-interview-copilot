import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SavedLlmProviderStatus } from "@/lib/byok-local";
import {
  DEFAULT_RESPONSE_PREFERENCES,
  type ResponsePreferences,
} from "@/lib/prompt-storage";
import { ModelStyleTray, ModelStyleTrigger } from "./ModelStyleTray";

const TWO_PROVIDERS: SavedLlmProviderStatus[] = [
  {
    id: "p1",
    name: "OpenAI",
    tokenLast4: "1234",
    baseUrl: "https://api.openai.com/v1",
    host: "api.openai.com",
    modelName: "gpt-4o",
  },
  {
    id: "p2",
    name: "Anthropic Proxy",
    tokenLast4: "5678",
    baseUrl: "https://openrouter.ai/api/v1",
    host: "openrouter.ai",
    modelName: "claude-3.7-sonnet",
  },
];

describe("ModelStyleTrigger & ModelStyleTray", () => {
  let happyWindow: Window;
  let container: HTMLDivElement;
  let root: Root;

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevActEnv = (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT;

  beforeEach(() => {
    happyWindow = new Window({ url: "http://localhost:3000" });
    (globalThis as unknown as { window: Window }).window = happyWindow;
    (globalThis as unknown as { document: Document }).document =
      happyWindow.document as unknown as Document;
    (globalThis as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement =
      happyWindow.HTMLElement as unknown as typeof HTMLElement;
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    happyWindow.close();
    (globalThis as unknown as { window: typeof prevWindow }).window =
      prevWindow;
    (globalThis as unknown as { document: typeof prevDocument }).document =
      prevDocument;
    (
      globalThis as unknown as { HTMLElement: typeof prevHTMLElement }
    ).HTMLElement = prevHTMLElement;
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  });

  it("shows model label without length badge for default length, and appends badge for non-default length", () => {
    act(() => {
      root.render(
        React.createElement(ModelStyleTrigger, {
          activeModelLabel: "gpt-4o",
          answerLength: "default",
          open: false,
          onToggle: () => {},
        }),
      );
    });
    const btn = container.querySelector("button");
    assert.ok(btn);
    assert.equal(btn.textContent, "gpt-4o");
    assert.equal(btn.getAttribute("aria-expanded"), "false");

    act(() => {
      root.render(
        React.createElement(ModelStyleTrigger, {
          activeModelLabel: "gpt-4o",
          answerLength: "detailed",
          open: true,
          onToggle: () => {},
        }),
      );
    });
    assert.equal(btn.textContent, "gpt-4o·Detailed");
    assert.equal(btn.getAttribute("aria-expanded"), "true");
  });

  it("hides empty-state Settings prompt when two or more providers are configured and switches providers immediately", () => {
    const selectedProviders: string[] = [];
    const prefPatches: Array<Partial<ResponsePreferences>> = [];

    act(() => {
      root.render(
        React.createElement(ModelStyleTray, {
          savedProviders: TWO_PROVIDERS,
          activeProviderId: "p1",
          switchingProviderId: null,
          providerError: null,
          preferences: DEFAULT_RESPONSE_PREFERENCES,
          onSelectProvider: (id) => selectedProviders.push(id),
          onUpdatePreferences: (patch) => prefPatches.push(patch),
          onOpenSettings: () => {},
        }),
      );
    });

    assert.equal(
      container.textContent?.includes("Manage in Settings"),
      false,
      "empty-state Settings shortcut must not render when >= 2 providers exist",
    );

    const buttons = Array.from(container.querySelectorAll("button"));
    const claudeBtn = buttons.find((b) =>
      b.textContent?.includes("claude-3.7-sonnet"),
    );
    assert.ok(claudeBtn);
    act(() => {
      claudeBtn.click();
    });
    assert.deepEqual(selectedProviders, ["p2"]);

    const detailedBtn = buttons.find(
      (b) => b.textContent?.trim() === "Detailed",
    );
    assert.ok(detailedBtn);
    act(() => {
      detailedBtn.click();
    });

    const executiveBtn = buttons.find(
      (b) => b.textContent?.trim() === "Executive",
    );
    assert.ok(executiveBtn);
    act(() => {
      executiveBtn.click();
    });

    assert.deepEqual(prefPatches, [
      { answerLength: "detailed" },
      { tone: "executive" },
    ]);
  });

  it("shows concise empty-state prompt with Settings shortcut when fewer than two providers are configured", () => {
    let openedSettings = false;
    act(() => {
      root.render(
        React.createElement(ModelStyleTray, {
          savedProviders: [TWO_PROVIDERS[0]],
          activeProviderId: "p1",
          switchingProviderId: null,
          providerError: null,
          preferences: DEFAULT_RESPONSE_PREFERENCES,
          onSelectProvider: () => {},
          onUpdatePreferences: () => {},
          onOpenSettings: () => {
            openedSettings = true;
          },
        }),
      );
    });

    assert.ok(
      container.textContent?.includes("Add another provider"),
      "should show concise prompt when only one provider is configured",
    );
    const settingsBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.includes("Manage in Settings"),
    );
    assert.ok(settingsBtn);
    act(() => {
      settingsBtn.click();
    });
    assert.equal(openedSettings, true);
  });
});
