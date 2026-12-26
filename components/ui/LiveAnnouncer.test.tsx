import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act, memo, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { AskListeningBanner } from "@/components/ask/AskListeningBanner";
import { CompactLiveTranscript } from "@/components/compact/CompactLiveTranscript";
import { TranscriptionDisplay } from "@/components/TranscriptionDisplay";
import { ChatThread } from "@/components/ui/ChatThread";
import {
  type AnnounceFn,
  LiveAnnouncerProvider,
  useLiveAnnouncement,
} from "@/components/ui/LiveAnnouncer";
import type { useAskMic } from "@/hooks/useAskMic";
import type { useMicPushToTalk } from "@/hooks/useMicPushToTalk";
import type { TranscriptionSegment } from "@/lib/types";

interface FakeNode {
  nodeName: string;
  tagName: string;
  nodeType: number;
  nodeValue?: string;
  childNodes: FakeNode[];
  parentNode: FakeNode | null;
  ownerDocument: FakeDocument | null;
  style: Record<string, string>;
  attributes: Map<string, string>;
  namespaceURI: string;
  readonly firstChild: FakeNode | null;
  readonly lastChild: FakeNode | null;
  readonly nextSibling: FakeNode | null;
  textContent: string;
  appendChild: (child: FakeNode) => FakeNode;
  insertBefore: (child: FakeNode, ref: FakeNode | null) => FakeNode;
  removeChild: (child: FakeNode) => FakeNode;
  setAttribute: (key: string, value: string) => void;
  removeAttribute: (key: string) => void;
  getAttribute: (key: string) => string | null;
  addEventListener: () => void;
  removeEventListener: () => void;
}

interface FakeDocument extends FakeNode {
  documentElement: FakeNode;
  body: FakeNode;
  activeElement: FakeNode | null;
  defaultView: typeof globalThis;
  createElement: (tag: string) => FakeNode;
  createElementNS: (_ns: string, tag: string) => FakeNode;
  createTextNode: (text: string) => FakeNode;
  createComment: (text: string) => FakeNode;
}

function createFakeDom(): { doc: FakeDocument; container: FakeNode } {
  const makeNode = (nodeName: string, nodeType = 1): FakeNode => {
    const node: FakeNode = {
      nodeName: nodeName.toUpperCase(),
      tagName: nodeName.toUpperCase(),
      nodeType,
      childNodes: [],
      parentNode: null,
      ownerDocument: null,
      style: {},
      attributes: new Map<string, string>(),
      namespaceURI: "http://www.w3.org/1999/xhtml",
      get firstChild() {
        return this.childNodes[0] ?? null;
      },
      get lastChild() {
        return this.childNodes[this.childNodes.length - 1] ?? null;
      },
      get nextSibling() {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
      },
      get textContent() {
        if (this.nodeType === 3) return this.nodeValue ?? "";
        return this.childNodes.map((child) => child.textContent).join("");
      },
      set textContent(value: string) {
        if (this.nodeType === 3) {
          this.nodeValue = String(value);
          return;
        }
        this.childNodes = [];
        if (value) {
          const textNode = makeNode("#text", 3);
          textNode.nodeValue = String(value);
          textNode.parentNode = this;
          textNode.ownerDocument = this.ownerDocument;
          this.childNodes.push(textNode);
        }
      },
      appendChild(child: FakeNode) {
        if (child.parentNode) {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      },
      insertBefore(child: FakeNode, ref: FakeNode | null) {
        if (child.parentNode) {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        if (!ref) {
          this.childNodes.push(child);
          return child;
        }
        const idx = this.childNodes.indexOf(ref);
        if (idx === -1) {
          this.childNodes.push(child);
        } else {
          this.childNodes.splice(idx, 0, child);
        }
        return child;
      },
      removeChild(child: FakeNode) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      setAttribute(key: string, value: string) {
        this.attributes.set(key, String(value));
      },
      removeAttribute(key: string) {
        this.attributes.delete(key);
      },
      getAttribute(key: string) {
        return this.attributes.get(key) ?? null;
      },
      addEventListener() {},
      removeEventListener() {},
    };
    return node;
  };

  const doc = makeNode("#document", 9) as FakeDocument;
  const html = makeNode("html", 1);
  const body = makeNode("body", 1);
  const container = makeNode("div", 1);
  html.ownerDocument = doc;
  body.ownerDocument = doc;
  container.ownerDocument = doc;
  html.appendChild(body);
  body.appendChild(container);
  doc.documentElement = html;
  doc.body = body;
  doc.activeElement = null;
  doc.defaultView = globalThis;
  doc.createElement = (tag: string) => {
    const el = makeNode(tag, 1);
    el.ownerDocument = doc;
    return el;
  };
  doc.createElementNS = (_ns: string, tag: string) => {
    const el = makeNode(tag, 1);
    el.ownerDocument = doc;
    return el;
  };
  doc.createTextNode = (text: string) => {
    const tn = makeNode("#text", 3);
    tn.nodeValue = String(text);
    tn.ownerDocument = doc;
    return tn;
  };
  doc.createComment = (text: string) => {
    const cn = makeNode("#comment", 8);
    cn.nodeValue = String(text);
    cn.ownerDocument = doc;
    return cn;
  };

  return { doc, container };
}

function findNodes(
  root: FakeNode,
  predicate: (node: FakeNode) => boolean,
): FakeNode[] {
  const results: FakeNode[] = [];
  const walk = (node: FakeNode) => {
    if (predicate(node)) {
      results.push(node);
    }
    for (const child of node.childNodes) {
      walk(child);
    }
  };
  walk(root);
  return results;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("LiveAnnouncerProvider and ARIA live regions", () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHtmlIFrameElement = (
    globalThis as unknown as { HTMLIFrameElement?: unknown }
  ).HTMLIFrameElement;
  const prevActEnv = (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT;

  let root: Root | null = null;
  let container: FakeNode;

  beforeEach(() => {
    const fake = createFakeDom();
    container = fake.container;
    (globalThis as unknown as { window: unknown }).window = globalThis;
    (globalThis as unknown as { document: unknown }).document = fake.doc;
    (
      globalThis as unknown as { HTMLIFrameElement: unknown }
    ).HTMLIFrameElement = class HTMLIFrameElement {};
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    (globalThis as unknown as { window: unknown }).window = prevWindow;
    (globalThis as unknown as { document: unknown }).document = prevDocument;
    (
      globalThis as unknown as { HTMLIFrameElement?: unknown }
    ).HTMLIFrameElement = prevHtmlIFrameElement;
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  });

  it("mounts persistent polite and assertive visually hidden live regions and supports duplicate re-announcement and clearing without re-rendering children", async () => {
    let announceRef: AnnounceFn | null = null;
    let childRenderCount = 0;

    const MemoChild = memo(function MemoChild() {
      const announce = useLiveAnnouncement();
      announceRef = announce;
      return React.createElement("div", { id: "child" }, "Child");
    });

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(
        React.createElement(
          LiveAnnouncerProvider,
          null,
          React.createElement(
            Profiler,
            {
              id: "child-profiler",
              onRender: () => {
                childRenderCount += 1;
              },
            },
            React.createElement(MemoChild),
          ),
        ),
      );
    });

    const politeNodes = findNodes(
      container,
      (n) => n.getAttribute("data-live-announcer") === "polite",
    );
    const assertiveNodes = findNodes(
      container,
      (n) => n.getAttribute("data-live-announcer") === "assertive",
    );

    assert.equal(politeNodes.length, 1);
    assert.equal(assertiveNodes.length, 1);

    const polite = politeNodes[0];
    const assertive = assertiveNodes[0];

    assert.equal(polite.getAttribute("role"), "status");
    assert.equal(polite.getAttribute("aria-live"), "polite");
    assert.equal(polite.getAttribute("aria-atomic"), "true");
    assert.equal(polite.getAttribute("class"), "sr-only");

    assert.equal(assertive.getAttribute("role"), "alert");
    assert.equal(assertive.getAttribute("aria-live"), "assertive");
    assert.equal(assertive.getAttribute("aria-atomic"), "true");
    assert.equal(assertive.getAttribute("class"), "sr-only");

    assert.equal(childRenderCount, 1);

    // Polite announcement
    await act(async () => {
      announceRef?.("Output copied to clipboard", { clearAfterMs: 0 });
      await sleep(40);
    });
    assert.equal(polite.textContent, "Output copied to clipboard");
    assert.equal(
      childRenderCount,
      1,
      "Announcing must not re-render provider children",
    );

    // Duplicate consecutive announcement clears immediately, then sets again
    await act(async () => {
      announceRef?.("Output copied to clipboard", { clearAfterMs: 0 });
    });
    assert.equal(
      polite.textContent,
      "",
      "Duplicate announcement should clear before re-setting",
    );

    await act(async () => {
      await sleep(40);
    });
    assert.equal(polite.textContent, "Output copied to clipboard");

    // Explicit clear
    await act(async () => {
      announceRef?.("");
    });
    assert.equal(polite.textContent, "");

    // Assertive announcement with auto-clear
    await act(async () => {
      announceRef?.("Microphone access denied", {
        politeness: "assertive",
        clearAfterMs: 60,
      });
      await sleep(40);
    });
    assert.equal(assertive.textContent, "Microphone access denied");

    await act(async () => {
      await sleep(80);
    });
    assert.equal(assertive.textContent, "");
    assert.equal(childRenderCount, 1);
  });

  it("exposes safe no-op useLiveAnnouncement outside LiveAnnouncerProvider", async () => {
    let announceFn: AnnounceFn | null = null;
    function Standalone() {
      announceFn = useLiveAnnouncement();
      return React.createElement("span", null, "ok");
    }

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(React.createElement(Standalone));
    });

    assert.equal(typeof announceFn, "function");
    assert.doesNotThrow(() => announceFn?.("Ignored safely"));
  });

  it("renders WCAG ARIA live attributes on TranscriptionDisplay, CompactLiveTranscript, ChatThread, and AskListeningBanner", () => {
    const segments: TranscriptionSegment[] = [
      {
        id: "seg-1",
        text: "Tell me about your distributed systems work.",
        startTime: 1,
        endTime: 3,
        isFinal: true,
        speaker: 0,
        words: [],
        timestamp: "2026-01-01T00:00:01.000Z",
      },
      {
        id: "seg-2",
        text: "Sure, I designed a...",
        startTime: 4,
        endTime: 5,
        isFinal: false,
        speaker: 1,
        words: [],
        timestamp: "2026-01-01T00:00:04.000Z",
      },
    ];

    const displayHtml = renderToStaticMarkup(
      React.createElement(TranscriptionDisplay, { segments }),
    );
    assert.match(displayHtml, /role="log"/);
    assert.match(displayHtml, /aria-live="polite"/);
    assert.match(displayHtml, /aria-relevant="additions"/);
    assert.match(
      displayHtml,
      /aria-live="off"/,
      "Interim segments should suppress live chatter",
    );

    const compactHtml = renderToStaticMarkup(
      React.createElement(CompactLiveTranscript, {
        segments,
        mode: "ticker",
        collapsed: false,
        onToggleCollapsed: () => {},
      }),
    );
    assert.match(compactHtml, /role="log"/);
    assert.match(compactHtml, /aria-live="polite"/);
    assert.match(compactHtml, /aria-relevant="additions"/);
    assert.match(compactHtml, /aria-live="off"/);

    const chatHtml = renderToStaticMarkup(
      React.createElement(ChatThread, {
        messages: [
          { id: "u1", role: "user", text: "What is Raft?", ts: 1000 },
          {
            id: "a1",
            role: "assistant",
            text: "Raft is a consensus algorithm...",
            pending: true,
            ts: 2000,
          },
        ],
      }),
    );
    assert.match(chatHtml, /role="log"/);
    assert.match(chatHtml, /aria-live="polite"/);
    assert.match(chatHtml, /aria-relevant="additions"/);
    assert.match(chatHtml, /aria-busy="true"/);
    assert.match(chatHtml, /aria-live="off"/);

    const bannerHtml = renderToStaticMarkup(
      React.createElement(AskListeningBanner, {
        askMic: {
          state: "recording",
          level: 0.4,
          transcript: "interim words",
          error: null,
          isActive: true,
          start: async () => {},
          stop: () => {},
          cancel: () => {},
        } as unknown as ReturnType<typeof useAskMic>,
        ptt: {
          isTapLocked: false,
          pointerHandlers: {},
          keyboardHandlers: {},
          cancel: () => {},
        } as unknown as ReturnType<typeof useMicPushToTalk>,
        density: "default",
      }),
    );
    assert.match(bannerHtml, /role="status"/);
    assert.match(bannerHtml, /aria-live="polite"/);
    assert.match(bannerHtml, /aria-live="off"[^>]*>interim words/);
  });
});
