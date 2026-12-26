import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { TranscriptionSegment } from "@/lib/types";

const { mock } = (await import("bun:test" as string)) as {
  mock: {
    module: (specifier: string, factory: () => Record<string, unknown>) => void;
  };
};

// ---------------------------------------------------------------------------
// Minimal DOM & storage harness for React 19 createRoot in Bun test
// ---------------------------------------------------------------------------
class MiniElement {
  nodeType = 1;
  nodeName: string;
  tagName: string;
  childNodes: MiniElement[] = [];
  children: MiniElement[] = [];
  parentNode: MiniElement | null = null;
  ownerDocument: MiniDocument;
  attributes = new Map<string, string>();
  textContent = "";
  style: Record<string, string> = {};

  constructor(tag: string, doc: MiniDocument) {
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = doc;
  }

  appendChild(child: MiniElement): MiniElement {
    child.parentNode = this;
    this.childNodes.push(child);
    if (child.nodeType === 1) this.children.push(child);
    return child;
  }

  removeChild(child: MiniElement): MiniElement {
    this.childNodes = this.childNodes.filter((c) => c !== child);
    this.children = this.children.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }

  insertBefore(child: MiniElement): MiniElement {
    return this.appendChild(child);
  }

  addEventListener() {}
  removeEventListener() {}
  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v));
  }
  removeAttribute(k: string) {
    this.attributes.delete(k);
  }
  getAttribute(k: string) {
    return this.attributes.get(k) ?? null;
  }
}

interface MiniDocument {
  nodeType: number;
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null;
  defaultView: unknown;
  createElement: (tag: string) => MiniElement;
  createTextNode: (text: string) => MiniElement;
  createComment: (text: string) => MiniElement;
  addEventListener: () => void;
  removeEventListener: () => void;
}

const localStoreMap = new Map<string, string>();
const localStore = {
  getItem(key: string) {
    return localStoreMap.get(key) ?? null;
  },
  setItem(key: string, value: string) {
    localStoreMap.set(key, String(value));
  },
  removeItem(key: string) {
    localStoreMap.delete(key);
  },
  clear() {
    localStoreMap.clear();
  },
};

const windowListeners = new Map<string, Set<EventListener>>();

const miniDoc: MiniDocument = {
  nodeType: 9,
  documentElement: null as unknown as MiniElement,
  body: null as unknown as MiniElement,
  activeElement: null,
  defaultView: null,
  createElement(tag: string) {
    return new MiniElement(tag, miniDoc);
  },
  createTextNode(text: string) {
    const n = new MiniElement("#text", miniDoc);
    n.nodeType = 3;
    n.textContent = text;
    return n;
  },
  createComment(text: string) {
    const n = new MiniElement("#comment", miniDoc);
    n.nodeType = 8;
    n.textContent = text;
    return n;
  },
  addEventListener() {},
  removeEventListener() {},
};
miniDoc.documentElement = new MiniElement("html", miniDoc);
miniDoc.body = new MiniElement("body", miniDoc);

const miniWindow = {
  document: miniDoc,
  HTMLIFrameElement: class {},
  localStorage: localStore,
  navigator: { userAgent: "" },
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
  setInterval: globalThis.setInterval.bind(globalThis),
  clearInterval: globalThis.clearInterval.bind(globalThis),
  addEventListener(type: string, fn: EventListener) {
    const set = windowListeners.get(type) ?? new Set();
    set.add(fn);
    windowListeners.set(type, set);
  },
  removeEventListener(type: string, fn: EventListener) {
    windowListeners.get(type)?.delete(fn);
  },
  dispatchEvent(event: Event) {
    const set = windowListeners.get(event.type);
    if (set) {
      for (const fn of Array.from(set)) {
        fn(event);
      }
    }
    return true;
  },
};
miniDoc.defaultView = miniWindow;

Object.assign(globalThis, {
  window: miniWindow,
  document: miniDoc,
  localStorage: localStore,
  navigator: miniWindow.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
});

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------
let capturedOnSegment: ((seg: TranscriptionSegment) => void) | null = null;
const eventOrder: string[] = [];
let persistCalls: TranscriptionSegment[][] = [];

mock.module("@/lib/analytics", () => ({
  trackAnalyticsEvent: () => {},
}));

mock.module("@/components/AppBackdropContext", () => ({
  useAppBackdrop: () => ({ isElectron: false }),
}));

mock.module("@/hooks/useClientReady", () => ({
  useClientReady: () => true,
}));

mock.module("@/lib/transcription/deepgramSession", () => ({
  startDeepgramSession: async (opts: {
    onSegment: (seg: TranscriptionSegment) => void;
  }) => {
    capturedOnSegment = opts.onSegment;
    return {
      stop: () => {
        eventOrder.push("stopHandle");
      },
      resetText: () => {},
    };
  },
}));

mock.module("@/lib/transcription/transcript-persistence", () => ({
  loadPersistedSegments: () => [],
  loadPersistedSegmentsAsync: async () => [],
  clearPersistedSegments: () => {},
  persistSegments: (segments: TranscriptionSegment[]) => {
    eventOrder.push("persistSegments");
    persistCalls.push(segments);
    localStore.setItem("ric.transcript.v1", JSON.stringify(segments));
  },
}));

const { TranscriptionProvider, useTranscription } = await import(
  "@/components/TranscriptionContext"
);

type TxValue = ReturnType<typeof useTranscription>;

function makeSegment(
  id: string,
  text: string,
  isFinal = true,
): TranscriptionSegment {
  return {
    id,
    text,
    words: [],
    startTime: 0,
    endTime: 1,
    isFinal,
    timestamp: "2026-01-01T00:00:00.000Z",
  };
}

describe("TranscriptionProvider unload & unmount transcript flush", () => {
  let root: Root | null = null;
  let container: MiniElement;

  beforeEach(() => {
    localStore.clear();
    windowListeners.clear();
    capturedOnSegment = null;
    eventOrder.length = 0;
    persistCalls = [];
    container = new MiniElement("div", miniDoc);
    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
  });

  it("flushes pending finalized segments synchronously on pagehide", async () => {
    let latest!: TxValue;
    function Probe() {
      latest = useTranscription();
      return null;
    }

    await act(async () => {
      root!.render(
        React.createElement(
          TranscriptionProvider,
          null,
          React.createElement(Probe),
        ),
      );
    });

    await act(async () => {
      await latest.startSession();
    });

    await act(async () => {
      capturedOnSegment?.(makeSegment("seg-1", "Explain Raft consensus.", true));
      capturedOnSegment?.(makeSegment("seg-2", "Interim partial...", false));
    });

    assert.equal(persistCalls.length, 0);

    miniWindow.dispatchEvent(new Event("pagehide"));

    assert.equal(persistCalls.length, 1);
    assert.equal(persistCalls[0].length, 1);
    assert.equal(persistCalls[0][0].text, "Explain Raft consensus.");
    assert.ok(localStore.getItem("ric.transcript.v1")?.includes("Raft consensus"));
  });

  it("flushes once when both beforeunload and pagehide fire (idempotent)", async () => {
    let latest!: TxValue;
    function Probe() {
      latest = useTranscription();
      return null;
    }

    await act(async () => {
      root!.render(
        React.createElement(
          TranscriptionProvider,
          null,
          React.createElement(Probe),
        ),
      );
    });

    await act(async () => {
      await latest.startSession();
    });

    await act(async () => {
      capturedOnSegment?.(
        makeSegment("seg-1", "How do you shard Postgres?", true),
      );
    });

    miniWindow.dispatchEvent(new Event("beforeunload"));
    miniWindow.dispatchEvent(new Event("pagehide"));

    assert.equal(
      persistCalls.length,
      1,
      "expected flushTranscriptPersist to be idempotent across beforeunload + pagehide",
    );
    assert.equal(persistCalls[0][0].text, "How do you shard Postgres?");
  });

  it("flushes pending finalized segments on unmount before stopHandle", async () => {
    let latest!: TxValue;
    function Probe() {
      latest = useTranscription();
      return null;
    }

    await act(async () => {
      root!.render(
        React.createElement(
          TranscriptionProvider,
          null,
          React.createElement(Probe),
        ),
      );
    });

    await act(async () => {
      await latest.startSession();
    });

    await act(async () => {
      capturedOnSegment?.(
        makeSegment("seg-1", "Walk me through your caching layer.", true),
      );
    });

    assert.equal(persistCalls.length, 0);

    await act(async () => {
      root!.unmount();
      root = null;
    });

    assert.equal(persistCalls.length, 1);
    assert.equal(
      persistCalls[0][0].text,
      "Walk me through your caching layer.",
    );
    assert.deepEqual(eventOrder, ["persistSegments", "stopHandle"]);
  });
});
