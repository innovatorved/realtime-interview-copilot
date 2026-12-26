import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act, memo, Profiler, useCallback, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppBackdropProvider } from "@/components/AppBackdropContext";
import {
  CopilotSessionProvider,
  useCopilotCompletion,
  useCopilotSession,
} from "@/components/CopilotSessionProvider";
import { TranscriptionCard } from "@/components/copilot/TranscriptionCard";
import { TranscriptionProvider } from "@/components/TranscriptionContext";
import { APP_SESSION_KEYS } from "@/lib/app-session-storage";
import type { CopilotTurn } from "@/lib/interview-memory";
import { createStreamFlusher } from "@/lib/stream-flush";

interface FakeStyle {
  setProperty: (key: string, value: string) => void;
  removeProperty: (key: string) => void;
}

interface FakeNode {
  nodeName: string;
  tagName: string;
  nodeType: number;
  nodeValue?: string;
  childNodes: FakeNode[];
  parentNode: FakeNode | null;
  ownerDocument: FakeDocument | null;
  style: FakeStyle;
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
  addEventListener: (type: string, fn: () => void) => void;
  removeEventListener: (type: string, fn: () => void) => void;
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

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function createFakeDom(): { doc: FakeDocument; container: FakeNode } {
  const makeNode = (nodeName: string, nodeType = 1): FakeNode => {
    const listeners = new Map<string, Set<() => void>>();
    const styleProps = new Map<string, string>();
    const node: FakeNode = {
      nodeName: nodeName.toUpperCase(),
      tagName: nodeName.toUpperCase(),
      nodeType,
      childNodes: [],
      parentNode: null,
      ownerDocument: null,
      style: {
        setProperty(key: string, value: string) {
          styleProps.set(key, value);
        },
        removeProperty(key: string) {
          styleProps.delete(key);
        },
      },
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
        if (value && this.ownerDocument) {
          this.appendChild(this.ownerDocument.createTextNode(String(value)));
        }
      },
      appendChild(child: FakeNode) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      },
      insertBefore(child: FakeNode, ref: FakeNode | null) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        const idx = ref ? this.childNodes.indexOf(ref) : -1;
        if (idx === -1) this.childNodes.push(child);
        else this.childNodes.splice(idx, 0, child);
        return child;
      },
      removeChild(child: FakeNode) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) this.childNodes.splice(idx, 1);
        child.parentNode = null;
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
      addEventListener(type: string, fn: () => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    };
    return node;
  };

  const doc = makeNode("#document", 9) as FakeDocument;
  doc.documentElement = makeNode("html", 1);
  doc.documentElement.ownerDocument = doc;
  doc.body = makeNode("body", 1);
  doc.body.ownerDocument = doc;
  doc.activeElement = doc.body;
  doc.defaultView = globalThis;
  doc.createElement = (tag: string) => {
    const node = makeNode(tag, 1);
    node.ownerDocument = doc;
    return node;
  };
  doc.createElementNS = (_ns: string, tag: string) => {
    const node = makeNode(tag, 1);
    node.ownerDocument = doc;
    return node;
  };
  doc.createTextNode = (text: string) => {
    const node = makeNode("#text", 3);
    node.nodeValue = text;
    node.ownerDocument = doc;
    return node;
  };
  doc.createComment = (text: string) => {
    const node = makeNode("#comment", 8);
    node.nodeValue = text;
    node.ownerDocument = doc;
    return node;
  };

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  return { doc, container };
}

class FakeHTMLIFrameElement {}

let root: Root | null = null;
let sessionStore: ReturnType<typeof createMemoryStorage>;

const GLOBAL_KEYS = [
  "HTMLIFrameElement",
  "document",
  "window",
  "IS_REACT_ACT_ENVIRONMENT",
  "sessionStorage",
  "localStorage",
  "navigator",
] as const;

describe("CopilotSessionProvider split completion context", () => {
  let savedDescriptors: Partial<
    Record<(typeof GLOBAL_KEYS)[number], PropertyDescriptor | undefined>
  > = {};

  beforeEach(() => {
    savedDescriptors = {};
    for (const key of GLOBAL_KEYS) {
      savedDescriptors[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    }

    const { doc, container } = createFakeDom();
    sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();

    Object.assign(globalThis, {
      HTMLIFrameElement: FakeHTMLIFrameElement,
      document: doc,
      window: globalThis,
      IS_REACT_ACT_ENVIRONMENT: true,
      sessionStorage: sessionStore,
      localStorage: localStore,
      navigator: { userAgent: "bun-test" },
    });

    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    try {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
    } finally {
      for (const key of GLOBAL_KEYS) {
        const prev = savedDescriptors[key];
        if (prev) {
          Object.defineProperty(globalThis, key, prev);
        } else {
          delete (globalThis as Record<string, unknown>)[key];
        }
      }
      savedDescriptors = {};
    }
  });
  it("keeps AskChatProvider, ContextCard, TranscriptionCard, and CompactToolbar at zero renders during steady-state 30ms token streaming", async () => {
    const renderCounts = {
      AskChatProvider: 0,
      ContextCard: 0,
      TranscriptionCard: 0,
      CompactToolbar: 0,
      OutputDisplay: 0,
    };

    const profilerCounts: Record<string, number> = {
      OutputDisplay: 0,
    };

    const sessionRef: {
      current: ReturnType<typeof useCopilotSession> | null;
    } = { current: null };
    let latestDisplayedCompletion = "";
    const savedPayloads: string[] = [];

    function SessionDriver() {
      sessionRef.current = useCopilotSession();
      return null;
    }

    function AskChatLikeConsumer() {
      renderCounts.AskChatProvider++;
      const { turns } = useCopilotSession();
      return React.createElement("div", null, `turns:${turns.length}`);
    }

    const ContextCardLike = memo(function ContextCardLike({
      autoAnswer,
      hasSessionData,
      onToggleAutoAnswer,
    }: {
      autoAnswer: boolean;
      hasSessionData: boolean;
      onToggleAutoAnswer: () => void;
    }) {
      renderCounts.ContextCard++;
      return React.createElement(
        "button",
        { type: "button", onClick: onToggleAutoAnswer },
        `${autoAnswer}:${hasSessionData}`,
      );
    });

    const CompactToolbarLike = memo(function CompactToolbarLike({
      hasCompletion,
      onSave,
    }: {
      hasCompletion: boolean;
      onSave: () => void;
    }) {
      renderCounts.CompactToolbar++;
      return React.createElement(
        "button",
        { type: "button", disabled: !hasCompletion, onClick: onSave },
        "Save",
      );
    });

    const OutputDisplayLike = memo(function OutputDisplayLike() {
      renderCounts.OutputDisplay++;
      const completion = useCopilotCompletion();
      latestDisplayedCompletion = completion;
      return React.createElement("article", null, completion);
    });

    const emptySegments: never[] = [];
    const noop = () => {};
    const triggerSaveRef: { current: (() => void) | null } = { current: null };

    function CopilotHost() {
      const {
        hasCompletion,
        getCompletion,
        autoAnswer,
        setAutoAnswer,
        focusedQuestion,
      } = useCopilotSession();
      const boxRef = useRef<HTMLDivElement | null>(null);

      const handleToggleAutoAnswer = useCallback(() => {
        setAutoAnswer(!autoAnswer);
      }, [autoAnswer, setAutoAnswer]);

      const handleSave = useCallback(() => {
        const latest = getCompletion();
        if (latest.trim()) {
          savedPayloads.push(latest);
        }
      }, [getCompletion]);
      triggerSaveRef.current = handleSave;

      return React.createElement(
        React.Fragment,
        null,
        React.createElement(ContextCardLike, {
          autoAnswer,
          hasSessionData: hasCompletion,
          onToggleAutoAnswer: handleToggleAutoAnswer,
        }),
        React.createElement(
          Profiler,
          {
            id: "TranscriptionCard",
            onRender: () => {
              renderCounts.TranscriptionCard++;
            },
          },
          React.createElement(TranscriptionCard, {
            transcriptionBoxRef: boxRef,
            segments: emptySegments,
            onClear: noop,
            focusedQuestion,
          }),
        ),
        React.createElement(CompactToolbarLike, {
          hasCompletion,
          onSave: handleSave,
        }),
        React.createElement(
          Profiler,
          {
            id: "OutputDisplay",
            onRender: (id) => {
              profilerCounts[id] = (profilerCounts[id] ?? 0) + 1;
            },
          },
          React.createElement(OutputDisplayLike),
        ),
      );
    }

    await act(async () => {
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
              React.createElement(SessionDriver),
              React.createElement(AskChatLikeConsumer),
              React.createElement(CopilotHost),
            ),
          ),
        ),
      );
    });

    assert.ok(sessionRef.current, "session handle should be initialized");
    assert.equal(
      "completion" in sessionRef.current,
      false,
      "CopilotSessionContext must omit streaming completion string",
    );
    assert.equal(sessionRef.current.hasCompletion, false);
    assert.equal(sessionRef.current.getCompletion(), "");

    // Initial non-empty token transition: hasCompletion flips false -> true once.
    let acc = "Token0";
    await act(async () => {
      sessionRef.current?.setCompletion(acc);
    });

    assert.equal(sessionRef.current.hasCompletion, true);
    assert.equal(sessionRef.current.getCompletion(), "Token0");
    assert.equal(latestDisplayedCompletion, "Token0");

    // Reset counters after initial non-empty token transition.
    renderCounts.AskChatProvider = 0;
    renderCounts.ContextCard = 0;
    renderCounts.TranscriptionCard = 0;
    renderCounts.CompactToolbar = 0;
    renderCounts.OutputDisplay = 0;
    profilerCounts.OutputDisplay = 0;

    // Simulate 30 deltas at 30ms intervals via createStreamFlusher.
    const flusher = createStreamFlusher(() => {
      sessionRef.current?.setCompletion(acc);
    }, 30);

    for (let i = 1; i <= 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 32));
      await act(async () => {
        acc += ` delta${i}`;
        flusher.schedule();
      });
    }
    await act(async () => {
      flusher.flush();
      flusher.dispose();
    });

    assert.equal(
      renderCounts.AskChatProvider,
      0,
      "AskChatProvider must not re-render on steady-state token flushes",
    );
    assert.equal(
      renderCounts.ContextCard,
      0,
      "ContextCard must not re-render on steady-state token flushes",
    );
    assert.equal(
      renderCounts.TranscriptionCard,
      0,
      "TranscriptionCard must not re-render on steady-state token flushes",
    );
    assert.equal(
      renderCounts.CompactToolbar,
      0,
      "CompactToolbar must not re-render on steady-state token flushes",
    );
    assert.equal(
      renderCounts.OutputDisplay,
      30,
      "Output display should render each flushed update",
    );
    assert.equal(
      profilerCounts.OutputDisplay,
      30,
      "Profiler should observe 30 commits on OutputDisplay",
    );
    assert.equal(latestDisplayedCompletion, acc);
    assert.equal(
      sessionRef.current.getCompletion(),
      acc,
      "getCompletion() must return exact latest streamed text for Save handlers",
    );

    // Invoke Save handler using stable ref-backed getCompletion() without re-rendering host.
    triggerSaveRef.current?.();
    assert.deepEqual(savedPayloads, [acc]);
  });

  it("updates displayed completion and hasCompletion for turn navigation, clearTurns, and sessionStorage hydration", async () => {
    sessionStore.setItem(
      APP_SESSION_KEYS.completion,
      "Hydrated previous answer",
    );

    const sessionRef: {
      current: ReturnType<typeof useCopilotSession> | null;
    } = { current: null };
    let displayedCompletion = "";

    function Probe() {
      sessionRef.current = useCopilotSession();
      displayedCompletion = useCopilotCompletion();
      return React.createElement("div", null, displayedCompletion);
    }

    await act(async () => {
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
              React.createElement(Probe),
            ),
          ),
        ),
      );
    });

    assert.ok(sessionRef.current);
    assert.equal(displayedCompletion, "Hydrated previous answer");
    assert.equal(sessionRef.current.hasCompletion, true);
    assert.equal(
      sessionRef.current.getCompletion(),
      "Hydrated previous answer",
    );

    const turn1: CopilotTurn = {
      id: "t1",
      question: "What is Raft?",
      answer: "Raft is a consensus algorithm.",
      createdAt: 1000,
      kind: "copilot",
    };
    const turn2: CopilotTurn = {
      id: "t2",
      question: "How does leader election work?",
      answer: "Nodes start elections after a randomized timeout.",
      createdAt: 2000,
      kind: "copilot",
    };

    await act(async () => {
      sessionRef.current?.pushCompletedTurn(turn1);
      sessionRef.current?.pushCompletedTurn(turn2);
      sessionRef.current?.setCompletion(turn2.answer);
    });

    assert.equal(displayedCompletion, turn2.answer);
    assert.equal(sessionRef.current.canGoPrevTurn, true);
    assert.equal(sessionRef.current.canGoNextTurn, false);

    await act(async () => {
      sessionRef.current?.goPrevTurn();
    });
    assert.equal(displayedCompletion, turn1.answer);
    assert.equal(sessionRef.current.hasCompletion, true);
    assert.equal(sessionRef.current.getCompletion(), turn1.answer);

    await act(async () => {
      sessionRef.current?.goNextTurn();
    });
    assert.equal(displayedCompletion, turn2.answer);

    await act(async () => {
      sessionRef.current?.goPrevTurn();
    });
    assert.equal(displayedCompletion, turn1.answer);

    await act(async () => {
      sessionRef.current?.goLatestTurn();
    });
    assert.equal(displayedCompletion, turn2.answer);

    await act(async () => {
      sessionRef.current?.clearTurns();
    });
    assert.equal(displayedCompletion, "");
    assert.equal(sessionRef.current.hasCompletion, false);
    assert.equal(sessionRef.current.getCompletion(), "");
    assert.equal(sessionRef.current.turns.length, 0);
  });
});
