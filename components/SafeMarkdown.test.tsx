import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { AppBackdropProvider } from "@/components/AppBackdropContext";
import { OutputPanel } from "@/components/compact/OutputPanel";
import {
  CopilotSessionProvider,
  useCopilotSession,
} from "@/components/CopilotSessionProvider";
import SafeMarkdown from "@/components/SafeMarkdown";
import { TranscriptionProvider } from "@/components/TranscriptionContext";
import { LiveAnnouncerProvider } from "@/components/ui/LiveAnnouncer";

const GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLIFrameElement",
  "Element",
  "Node",
  "Document",
  "EventTarget",
  "Event",
  "MouseEvent",
  "localStorage",
  "sessionStorage",
] as const;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("SafeMarkdown syntax highlighting and per-block copy", () => {
  let domWindow: Window;
  let savedGlobals: Map<string, PropertyDescriptor | undefined>;
  let prevActEnv: boolean | undefined;
  let root: Root | null = null;
  let container: HTMLDivElement;
  let copiedTexts: string[];

  beforeEach(() => {
    copiedTexts = [];
    domWindow = new Window({ url: "http://localhost/" });
    savedGlobals = new Map();
    for (const key of GLOBAL_KEYS) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    prevActEnv = (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT;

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
    Object.defineProperty(globalThis, "navigator", {
      value: {
        clipboard: {
          writeText: async (text: string) => {
            copiedTexts.push(text);
          },
        },
      },
      configurable: true,
      writable: true,
    });
    for (const key of [
      "HTMLElement",
      "HTMLIFrameElement",
      "Element",
      "Node",
      "Document",
      "EventTarget",
      "Event",
      "MouseEvent",
      "localStorage",
      "sessionStorage",
    ] as const) {
      Object.defineProperty(globalThis, key, {
        value: (domWindow as unknown as Record<string, unknown>)[key],
        configurable: true,
        writable: true,
      });
    }
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;

    const domDoc = domWindow.document as unknown as Document;
    container = domDoc.createElement("div");
    domDoc.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    domWindow.close();
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as unknown as Record<string, unknown>)[key];
      }
    }
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  });

  it("renders syntax-highlighted token spans, language badge, and working copy button for fenced code blocks", async () => {
    const markdown = [
      "Approach:",
      "",
      "```python",
      "def add(a: int, b: int) -> int:",
      "    return a + b",
      "```",
    ].join("\n");

    await act(async () => {
      root = createRoot(container);
      root.render(
        <LiveAnnouncerProvider>
          <SafeMarkdown>{markdown}</SafeMarkdown>
        </LiveAnnouncerProvider>,
      );
    });

    const codeEl = container.querySelector("pre code");
    assert.ok(codeEl, "Expected a fenced code block inside <pre><code>");
    assert.match(codeEl.className, /\bhljs\b/);
    assert.match(codeEl.className, /\blanguage-python\b/);

    const keywordSpans = container.querySelectorAll("pre code .hljs-keyword");
    assert.ok(
      keywordSpans.length >= 2,
      "Expected syntax-highlighted keyword spans for def and return",
    );

    const badge = container.querySelector(".not-prose span");
    assert.equal(badge?.textContent, "python");

    const copyBtn = container.querySelector(
      'button[aria-label="Copy python code"]',
    ) as HTMLButtonElement | null;
    assert.ok(copyBtn, "Expected per-block Copy button");
    assert.equal(copyBtn.textContent, "Copy");

    await act(async () => {
      copyBtn.click();
      await sleep(40);
    });

    assert.deepEqual(copiedTexts, [
      "def add(a: int, b: int) -> int:\n    return a + b",
    ]);
    assert.equal(copyBtn.textContent, "Copied");

    const politeRegion = container.querySelector(
      '[data-live-announcer="polite"]',
    );
    assert.equal(politeRegion?.textContent, "Code copied to clipboard");
  });

  it("preserves HTML and URL sanitization while rendering highlighted code", () => {
    const markdown = [
      '<script>alert("xss")</script>',
      '<img src="x" onerror="alert(1)" />',
      "[click](javascript:alert(1))",
      "",
      "```html",
      "<script>alert(1)</script>",
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(<SafeMarkdown>{markdown}</SafeMarkdown>);

    assert.doesNotMatch(html, /<script\b/i);
    assert.doesNotMatch(html, /<img\b/i);
    assert.doesNotMatch(html, /onerror=/i);
    assert.doesNotMatch(html, /javascript:/i);
    assert.match(html, /hljs-name/);
  });

  it("leaves inline code unwrapped without a code block header or copy button", () => {
    const html = renderToStaticMarkup(
      <SafeMarkdown>{"Use `OrderedDict` for `O(1)` lookups."}</SafeMarkdown>,
    );

    assert.match(html, /<code>OrderedDict<\/code>/);
    assert.match(html, /<code>O\(1\)<\/code>/);
    assert.doesNotMatch(html, /<pre\b/);
    assert.doesNotMatch(html, /Copy code/);
  });

  it("falls back to plain unhighlighted code with a code badge for unlabeled and unknown languages", async () => {
    const markdown = [
      "```",
      "plain text block",
      "```",
      "",
      "```notareallang",
      "foo bar baz",
      "```",
    ].join("\n");

    await act(async () => {
      root = createRoot(container);
      root.render(<SafeMarkdown>{markdown}</SafeMarkdown>);
    });

    const blocks = container.querySelectorAll(".not-prose");
    assert.equal(blocks.length, 2);

    assert.equal(blocks[0]?.querySelector("span")?.textContent, "code");
    for (const block of Array.from(blocks)) {
      const tokenSpans = block.querySelectorAll("pre code span[class^='hljs']");
      assert.equal(
        tokenSpans.length,
        0,
        "Unlabeled/unknown fences should render plain unhighlighted code",
      );
      const copyBtn = block.querySelector("button");
      assert.ok(copyBtn, "Expected Copy button on fallback code block");
    }

    const firstBtn = blocks[0]?.querySelector("button") as HTMLButtonElement;
    await act(async () => {
      firstBtn.click();
      await sleep(20);
    });
    assert.deepEqual(copiedTexts, ["plain text block"]);
  });

  it("handles unclosed fenced code blocks during live streaming without throwing", async () => {
    const streamingMarkdown = "```python\ndef solve(x):\n    return x * 2";

    await act(async () => {
      root = createRoot(container);
      root.render(<SafeMarkdown>{streamingMarkdown}</SafeMarkdown>);
    });

    const codeEl = container.querySelector("pre code");
    assert.ok(codeEl);
    assert.match(codeEl.className, /\bhljs\b/);
    assert.equal(codeEl.textContent?.trim(), "def solve(x):\n    return x * 2");
    assert.ok(container.querySelector('button[aria-label="Copy python code"]'));
  });

  it("renders a working whole-answer Copy button in compact OutputPanel even without a focused question or turn stepper", async () => {
    const answerMarkdown = "Use a hash map.\n\n```ts\nconst x = 1;\n```";
    let triggerSetCompletion: ((value: string) => void) | null = null;

    function Harness() {
      const { setCompletion } = useCopilotSession();
      useEffect(() => {
        triggerSetCompletion = (value: string) => setCompletion(value);
      }, [setCompletion]);

      return (
        <OutputPanel
          outputMode="transcript"
          chatMessages={[]}
          chatError={null}
          chatIsStreaming={false}
          error={null}
          activeFlag={null}
        />
      );
    }

    await act(async () => {
      root = createRoot(container);
      root.render(
        <LiveAnnouncerProvider>
          <AppBackdropProvider>
            <TranscriptionProvider>
              <CopilotSessionProvider>
                <Harness />
              </CopilotSessionProvider>
            </TranscriptionProvider>
          </AppBackdropProvider>
        </LiveAnnouncerProvider>,
      );
    });

    await act(async () => {
      triggerSetCompletion?.(answerMarkdown);
    });

    const copyAnswerBtn = container.querySelector(
      'button[aria-label="Copy answer"]',
    ) as HTMLButtonElement | null;
    assert.ok(
      copyAnswerBtn,
      "Expected compact completion header Copy button without focusedQuestion or turnsCount",
    );
    assert.equal(copyAnswerBtn.textContent, "Copy");

    await act(async () => {
      copyAnswerBtn.click();
      await sleep(40);
    });

    assert.deepEqual(copiedTexts, [answerMarkdown]);
    assert.equal(copyAnswerBtn.textContent, "Copied");

    const politeRegion = container.querySelector(
      '[data-live-announcer="polite"]',
    );
    assert.equal(politeRegion?.textContent, "Output copied to clipboard");
  });
});
