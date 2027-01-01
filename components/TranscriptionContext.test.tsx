import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React, {
  act,
  Profiler,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Root } from "react-dom/client";
import type {
  DeepgramSessionCallbacks,
  DeepgramSessionHandle,
} from "@/lib/transcription/deepgramSession";
import type { HistoryData, TranscriptionSegment } from "@/lib/types";

// ---------------------------------------------------------------------------
// Minimal DOM shim for running React 19 (react-dom/client) in bun:test
// without adding third-party DOM dependencies to package.json.
// ---------------------------------------------------------------------------
class MiniNode {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument | null = null;
  private _text = "";

  constructor(nodeType: number, nodeName: string, doc: MiniDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }

  get nodeValue(): string | null {
    return this.nodeType === 3 || this.nodeType === 8 ? this._text : null;
  }

  set nodeValue(val: string | null) {
    this._text = val ?? "";
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return this._text;
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    this._text = String(val ?? "");
    if (this.nodeType === 1) {
      this.childNodes = [];
      if (this._text) {
        const tn = new MiniText(this._text, this.ownerDocument);
        tn.parentNode = this;
        this.childNodes.push(tn);
      }
    }
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, before: MiniNode | null): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    if (!before) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(before);
    if (idx === -1) {
      this.childNodes.push(child);
    } else {
      this.childNodes.splice(idx, 0, child);
    }
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(other: MiniNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class MiniText extends MiniNode {
  constructor(text: string, doc: MiniDocument | null) {
    super(3, "#text", doc);
    this.nodeValue = text;
  }
}

class MiniComment extends MiniNode {
  constructor(text: string, doc: MiniDocument | null) {
    super(8, "#comment", doc);
    this.nodeValue = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  private listeners = new Map<string, Set<(e: unknown) => void>>();
  disabled = false;
  type = "";
  value = "";
  checked = false;
  tabIndex = 0;

  constructor(tag: string, doc: MiniDocument | null) {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(val: string) {
    this.attributes.set("class", val);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  addEventListener(type: string, fn: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event: {
    type: string;
    target?: unknown;
    currentTarget?: unknown;
    bubbles?: boolean;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  }): boolean {
    event.target = event.target ?? this;
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur instanceof MiniElement) {
        event.currentTarget = cur;
        const handlers = cur.listeners.get(event.type);
        if (handlers) {
          for (const fn of handlers) fn(event);
        }
      }
      if (!event.bubbles) break;
      cur = cur.parentNode;
    }
    return !event.defaultPrevented;
  }

  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  focus() {}
  blur() {}

  findByAttribute(name: string, value: string): MiniElement | null {
    if (this.attributes.get(name) === value) return this;
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        const found = child.findByAttribute(name, value);
        if (found) return found;
      }
    }
    return null;
  }
}

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }

  createComment(text: string): MiniComment {
    return new MiniComment(text, this);
  }

  addEventListener(type: string, fn: (e: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  querySelectorAll() {
    return [];
  }
}

// Install minimal browser globals before importing React DOM and app components.
const miniDocument = new MiniDocument();
const windowListeners = new Map<string, Set<(e: unknown) => void>>();
const memoryStorage = new Map<string, string>();

const storageShim = {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => {
    memoryStorage.set(k, String(v));
  },
  removeItem: (k: string) => {
    memoryStorage.delete(k);
  },
  clear: () => {
    memoryStorage.clear();
  },
  key: (i: number) => Array.from(memoryStorage.keys())[i] ?? null,
  get length() {
    return memoryStorage.size;
  },
};

class MiniIFrameElement extends MiniElement {}

const miniWindow = {
  document: miniDocument,
  localStorage: storageShim,
  sessionStorage: storageShim,
  location: { href: "http://localhost:3000/", origin: "http://localhost:3000" },
  navigator: { userAgent: "bun-test" },
  addEventListener: (type: string, fn: (e: unknown) => void) => {
    let set = windowListeners.get(type);
    if (!set) {
      set = new Set();
      windowListeners.set(type, set);
    }
    set.add(fn);
  },
  removeEventListener: (type: string, fn: (e: unknown) => void) => {
    windowListeners.get(type)?.delete(fn);
  },
  dispatchEvent: (event: { type: string }) => {
    const set = windowListeners.get(event.type);
    if (set) {
      for (const fn of set) fn(event);
    }
    return true;
  },
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
  setInterval: globalThis.setInterval.bind(globalThis),
  clearInterval: globalThis.clearInterval.bind(globalThis),
  requestAnimationFrame: (cb: FrameRequestCallback) =>
    globalThis.setTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id: number) => globalThis.clearTimeout(id),
  HTMLElement: MiniElement,
  HTMLIFrameElement: MiniIFrameElement,
  Element: MiniElement,
  Node: MiniNode,
  Text: MiniText,
  Comment: MiniComment,
  Event: class MiniEvent {
    type: string;
    bubbles: boolean;
    cancelable: boolean;
    defaultPrevented = false;
    constructor(
      type: string,
      init?: { bubbles?: boolean; cancelable?: boolean },
    ) {
      this.type = type;
      this.bubbles = Boolean(init?.bubbles);
      this.cancelable = Boolean(init?.cancelable);
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
    stopPropagation() {}
  },
};

miniDocument.defaultView = miniWindow;

const GLOBAL_SHIM_KEYS = [
  "IS_REACT_ACT_ENVIRONMENT",
  "window",
  "document",
  "localStorage",
  "sessionStorage",
  "HTMLElement",
  "Element",
  "Node",
  "Text",
  "Comment",
] as const;

let savedGlobalDescriptors: Partial<
  Record<(typeof GLOBAL_SHIM_KEYS)[number], PropertyDescriptor | undefined>
> = {};

function installMiniDomGlobals() {
  savedGlobalDescriptors = {};
  for (const key of GLOBAL_SHIM_KEYS) {
    savedGlobalDescriptors[key] = Object.getOwnPropertyDescriptor(
      globalThis,
      key,
    );
  }
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: miniWindow,
    document: miniDocument,
    localStorage: storageShim,
    sessionStorage: storageShim,
    HTMLElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
    Text: MiniText,
    Comment: MiniComment,
  });
}

function restoreMiniDomGlobals() {
  for (const key of GLOBAL_SHIM_KEYS) {
    const prev = savedGlobalDescriptors[key];
    if (prev) {
      Object.defineProperty(globalThis, key, prev);
    } else {
      delete (globalThis as Record<string, unknown>)[key];
    }
  }
  savedGlobalDescriptors = {};
}

// ---------------------------------------------------------------------------
// Mock Deepgram session + persistence so TranscriptionProvider runs purely
// in-memory and exposes its live callbacks to the test, without leaking mocks
// into other test files in the same bun test process.
// ---------------------------------------------------------------------------
let activeDeepgramCallbacks: DeepgramSessionCallbacks | null = null;
let suiteMocksActive = false;

const realDeepgramSession = {
  ...(await import("@/lib/transcription/deepgramSession")),
};
const realTranscriptPersistence = {
  ...(await import("@/lib/transcription/transcript-persistence")),
};
const realPosthog = {
  ...(await import("posthog-js")),
};
const realAnalytics = {
  ...(await import("@/lib/analytics")),
};
const realInterviewContext = {
  ...(await import("@/components/InterviewContextProvider")),
};
const realAppBackdrop = {
  ...(await import("@/components/AppBackdropContext")),
};

const { mock } = (await import("bun:test" as string)) as {
  mock: {
    module: (specifier: string, factory: () => Record<string, unknown>) => void;
  };
};

mock.module("@/lib/transcription/deepgramSession", () => ({
  ...realDeepgramSession,
  startDeepgramSession: async (
    callbacks: DeepgramSessionCallbacks,
    ...rest: unknown[]
  ): Promise<DeepgramSessionHandle> => {
    if (!suiteMocksActive) {
      return (
        realDeepgramSession.startDeepgramSession as (
          cb: DeepgramSessionCallbacks,
          ...args: unknown[]
        ) => Promise<DeepgramSessionHandle>
      )(callbacks, ...rest);
    }
    activeDeepgramCallbacks = callbacks;
    callbacks.onState("live");
    return {
      stop: () => {
        activeDeepgramCallbacks = null;
      },
      resetText: () => {},
      setSystemEnabled: () => {},
      setMicEnabled: async () => {},
    };
  },
}));

mock.module("@/lib/transcription/transcript-persistence", () => ({
  ...realTranscriptPersistence,
  loadPersistedSegments: () =>
    suiteMocksActive ? [] : realTranscriptPersistence.loadPersistedSegments(),
  loadPersistedSegmentsAsync: async () =>
    suiteMocksActive
      ? []
      : realTranscriptPersistence.loadPersistedSegmentsAsync(),
  persistSegments: (segments: TranscriptionSegment[]) => {
    if (!suiteMocksActive) {
      realTranscriptPersistence.persistSegments(segments);
    }
  },
  clearPersistedSegments: () => {
    if (!suiteMocksActive) {
      realTranscriptPersistence.clearPersistedSegments();
    }
  },
  createDeferredPersistScheduler: (
    ...args: Parameters<
      typeof realTranscriptPersistence.createDeferredPersistScheduler
    >
  ) =>
    suiteMocksActive
      ? {
          markDirtyAndSchedule: () => {},
          flushNow: () => {},
          dispose: () => {},
        }
      : realTranscriptPersistence.createDeferredPersistScheduler(...args),
}));

mock.module("posthog-js", () => ({
  ...realPosthog,
  default: new Proxy(realPosthog.default, {
    get(target, prop, receiver) {
      if (
        suiteMocksActive &&
        (prop === "capture" ||
          prop === "captureException" ||
          prop === "init" ||
          prop === "identify" ||
          prop === "reset")
      ) {
        return () => {};
      }
      return Reflect.get(target, prop, receiver);
    },
  }),
}));

mock.module("@/lib/analytics", () => ({
  ...realAnalytics,
  trackAnalyticsEvent: (
    ...args: Parameters<typeof realAnalytics.trackAnalyticsEvent>
  ) => {
    if (!suiteMocksActive) {
      realAnalytics.trackAnalyticsEvent(...args);
    }
  },
  trackAnalyticsException: (
    ...args: Parameters<typeof realAnalytics.trackAnalyticsException>
  ) => {
    if (!suiteMocksActive) {
      realAnalytics.trackAnalyticsException(...args);
    }
  },
}));

mock.module("@/components/InterviewContextProvider", () => ({
  ...realInterviewContext,
  useInterviewContext: () =>
    suiteMocksActive
      ? {
          interviewNotes: "",
          resumeText: null,
          resumeFileName: null,
          jobDescription: "",
          setInterviewNotes: () => {},
          setJobDescription: () => {},
          setResumeParsed: () => {},
          clearResume: () => {},
          saveContext: async () => {},
          isLoading: false,
          isSaving: false,
          error: null,
        }
      : realInterviewContext.useInterviewContext(),
}));

mock.module("@/components/AppBackdropContext", () => ({
  ...realAppBackdrop,
  useAppBackdrop: () =>
    suiteMocksActive
      ? {
          isElectron: false,
        }
      : realAppBackdrop.useAppBackdrop(),
}));

// Dynamically import after globals & mocks are registered.
const { createRoot } = await import("react-dom/client");
const {
  TranscriptionProvider,
  useAudioLevel,
  useMicAudioLevel,
  useTranscription,
  useTranscriptionActions,
  useTranscriptionData,
  useTranscriptionSession,
  useTranscriptionSpeaking,
} = await import("@/components/TranscriptionContext");
const { AskChatProvider } = await import("@/components/AskChatProvider");
const { CopilotSessionProvider } = await import(
  "@/components/CopilotSessionProvider"
);
const { default: RecorderTranscriber } = await import("@/components/recorder");
const { OutputCard } = await import("@/components/copilot/OutputCard");
const { default: SafeMarkdown } = await import("@/components/SafeMarkdown");
const { AlertBanner } = await import("@/components/shell/AlertBanner");
const { useGlobalShortcuts } = await import("@/hooks/useGlobalShortcuts");

function instrumentMemoComponent<P extends object>(
  memoComp: unknown,
  onRender: () => void,
  name: string,
): React.MemoExoticComponent<(props: P) => React.ReactNode> {
  const m = memoComp as {
    $$typeof?: symbol;
    type?: (props: P) => React.ReactNode;
    compare?: ((prev: Readonly<P>, next: Readonly<P>) => boolean) | null;
  };
  assert.equal(
    m.$$typeof,
    Symbol.for("react.memo"),
    `${name} must be wrapped in React.memo`,
  );
  const inner = m.type;
  assert.equal(typeof inner, "function", `${name}.type must be a function`);
  return React.memo(function Instrumented(props: P) {
    onRender();
    return inner!(props);
  }, m.compare ?? undefined);
}

describe("TranscriptionContext split & callback memoization", () => {
  it("isolates 20 consecutive interim speech updates from non-transcript consumers, handles isSpeaking toggles, and dismisses errors", async () => {
    suiteMocksActive = true;
    installMiniDomGlobals();
    const container = miniDocument.createElement("div");
    miniDocument.body.appendChild(container);
    const root: Root = createRoot(container as unknown as HTMLElement);
    try {
      const counts: Record<string, number> = {
        MainPage: 0,
        AskChatProvider: 0,
        CopilotSessionProvider: 0,
        RecorderTranscriber: 0,
        History: 0,
        QuestionAssistant: 0,
        SettingsPanel: 0,
        OutputCard: 0,
        SafeMarkdownOutput: 0,
        SafeMarkdownHistory: 0,
        TranscriptDataConsumer: 0,
        LegacyCombinedConsumer: 0,
      };

      const bump = (id: string) => () => {
        counts[id] = (counts[id] ?? 0) + 1;
      };

      let actionsRef: ReturnType<typeof useTranscriptionActions> | null = null;
      let latestTranscribedText = "";
      let latestSegmentCount = 0;

      function ActionsCapture() {
        const actions = useTranscriptionActions();
        actionsRef = actions;
        return null;
      }

      // Represents the pre-split combined subscription behavior ("before").
      function LegacyCombinedConsumer() {
        counts.LegacyCombinedConsumer += 1;
        const ctx = useTranscription();
        return React.createElement("span", null, ctx.transcribedText.length);
      }

      function TranscriptDataConsumer() {
        counts.TranscriptDataConsumer += 1;
        const { transcribedText, transcriptionSegments } =
          useTranscriptionData();
        latestTranscribedText = transcribedText;
        latestSegmentCount = transcriptionSegments.length;
        return React.createElement(
          "div",
          { "data-testid": "transcript" },
          transcribedText,
        );
      }

      const InstrumentedRecorder = instrumentMemoComponent<{
        compact?: boolean;
      }>(
        RecorderTranscriber,
        bump("RecorderTranscriber"),
        "RecorderTranscriber",
      );
      const InstrumentedOutputCard = instrumentMemoComponent<
        React.ComponentProps<typeof OutputCard>
      >(OutputCard, bump("OutputCard"), "OutputCard");
      const InstrumentedSafeMarkdownHistory = instrumentMemoComponent<
        React.ComponentProps<typeof SafeMarkdown>
      >(SafeMarkdown, bump("SafeMarkdownHistory"), "SafeMarkdown");
      const InstrumentedSafeMarkdownOutput = instrumentMemoComponent<
        React.ComponentProps<typeof SafeMarkdown>
      >(SafeMarkdown, bump("SafeMarkdownOutput"), "SafeMarkdown");

      function CopilotTab({
        addInSavedData,
      }: {
        addInSavedData: (d: HistoryData) => Promise<boolean>;
      }) {
        // Subscribes to high-frequency transcript data just like components/copilot.tsx.
        const { transcriptionSegments } = useTranscriptionData();
        const [completion] = useState(
          "## Answer\nUse a **token bucket** limiter.",
        );
        const handleSave = useCallback(async () => {
          return addInSavedData({ data: completion, tag: "Copilot" });
        }, [addInSavedData, completion]);

        return React.createElement(
          "div",
          null,
          React.createElement("span", null, transcriptionSegments.length),
          React.createElement(InstrumentedRecorder),
          React.createElement(InstrumentedOutputCard, {
            onSave: handleSave,
          }),
        );
      }

      function HistoryTab({ content }: { content: string }) {
        counts.History += 1;
        return React.createElement(
          InstrumentedSafeMarkdownHistory,
          null,
          content,
        );
      }

      function QuestionAssistantTab() {
        counts.QuestionAssistant += 1;
        return React.createElement("div", null, "Ask AI");
      }

      function SettingsPanelTab() {
        counts.SettingsPanel += 1;
        return React.createElement("div", null, "Settings");
      }

      function MainPageHarness() {
        counts.MainPage += 1;
        const { errorMessage } = useTranscriptionSession();
        const { dismissError } = useTranscriptionActions();
        const [activeTab, setActiveTab] = useState<
          "copilot" | "ask-ai" | "notes" | "settings"
        >("copilot");

        useGlobalShortcuts({
          compactMode: false,
          byokReady: true,
          activeTab,
          setActiveTab,
        });

        const addInSavedData = useCallback(async (_d: HistoryData) => true, []);

        return React.createElement(
          "div",
          null,
          errorMessage
            ? React.createElement(AlertBanner, {
                message: errorMessage,
                onDismiss: dismissError,
              })
            : null,
          React.createElement(CopilotTab, { addInSavedData }),
          React.createElement(QuestionAssistantTab),
          React.createElement(HistoryTab, {
            content: "### Saved Note\n- Keep latency under 50ms",
          }),
          React.createElement(SettingsPanelTab),
        );
      }

      // Track SafeMarkdown memoization independently when its parent re-renders.
      function SafeMarkdownStandalone({ text }: { text: string }) {
        return React.createElement(InstrumentedSafeMarkdownOutput, null, text);
      }

      // Wrapper that forces a parent re-render without changing SafeMarkdown text
      // to verify React.memo on SafeMarkdown independently.
      let triggerStandaloneParentRender: (() => void) | null = null;
      function MemoCheckHost() {
        const [, setTick] = useState(0);
        const setTickRef = useRef(setTick);
        setTickRef.current = setTick;
        useEffect(() => {
          triggerStandaloneParentRender = () =>
            setTickRef.current((n) => n + 1);
        }, []);
        return React.createElement(SafeMarkdownStandalone, {
          text: "**Unchanged markdown**",
        });
      }

      await act(async () => {
        root.render(
          React.createElement(
            TranscriptionProvider,
            null,
            React.createElement(ActionsCapture),
            React.createElement(
              Profiler,
              {
                id: "CopilotSessionProvider",
                onRender: bump("CopilotSessionProvider"),
              },
              React.createElement(
                CopilotSessionProvider,
                null,
                React.createElement(
                  Profiler,
                  { id: "AskChatProvider", onRender: bump("AskChatProvider") },
                  React.createElement(
                    AskChatProvider,
                    null,
                    React.createElement("div", null, "ask-chat-idle"),
                  ),
                ),
              ),
            ),
            React.createElement(MainPageHarness),
            React.createElement(TranscriptDataConsumer),
            React.createElement(LegacyCombinedConsumer),
            React.createElement(MemoCheckHost),
          ),
        );
      });

      assert.ok(actionsRef, "TranscriptionActionsContext should be populated");
      const actions = actionsRef as ReturnType<typeof useTranscriptionActions>;

      // Start the mocked live transcription session.
      await act(async () => {
        await actions.startSession();
      });
      assert.ok(
        activeDeepgramCallbacks,
        "startDeepgramSession should have registered callbacks",
      );
      const dgCallbacks = activeDeepgramCallbacks as DeepgramSessionCallbacks;

      // Snapshot render counts BEFORE the 20 interim speech updates.
      const before = { ...counts };

      for (let i = 1; i <= 20; i++) {
        await act(async () => {
          dgCallbacks.onTranscribedText((prev) =>
            prev ? `${prev} word${i}` : `word${i}`,
          );
          const seg: TranscriptionSegment = {
            id: "segment-0",
            text: `Tell me about distributed caching word${i}`,
            words: [],
            startTime: 0,
            endTime: i * 0.15,
            isFinal: false,
            speaker: 0,
            timestamp: "2026-01-01T00:00:00.000Z",
          };
          dgCallbacks.onSegment(seg);
        });
      }

      const deltas = Object.fromEntries(
        Object.keys(counts).map((k) => [k, counts[k] - before[k]]),
      );

      // Verify transcript updates actually flowed through TranscriptionDataContext.
      assert.equal(deltas.TranscriptDataConsumer, 20);
      assert.equal(deltas.LegacyCombinedConsumer, 20);
      assert.ok(latestTranscribedText.includes("word20"));
      assert.equal(latestSegmentCount, 1);

      // Acceptance criteria: ZERO re-renders across all 20 interim updates for
      // every non-transcript consumer and memoized card.
      assert.equal(
        deltas.MainPage,
        0,
        "MainPage must not re-render on interim updates",
      );
      assert.equal(
        deltas.AskChatProvider,
        0,
        "AskChatProvider must not re-render on interim updates",
      );
      assert.equal(
        deltas.CopilotSessionProvider,
        0,
        "CopilotSessionProvider must not re-render on interim updates",
      );
      assert.equal(
        deltas.RecorderTranscriber,
        0,
        "RecorderTranscriber must not re-render on interim updates",
      );
      assert.equal(
        deltas.History,
        0,
        "History must not re-render on interim updates",
      );
      assert.equal(
        deltas.QuestionAssistant,
        0,
        "QuestionAssistant must not re-render on interim updates",
      );
      assert.equal(
        deltas.SettingsPanel,
        0,
        "SettingsPanel must not re-render on interim updates",
      );
      assert.equal(
        deltas.OutputCard,
        0,
        "OutputCard must not re-render when completion is unchanged",
      );
      assert.equal(
        deltas.SafeMarkdownHistory,
        0,
        "SafeMarkdown in History must not re-render on interim updates",
      );

      // Verify React.memo on SafeMarkdown skips re-render even when parent re-renders.
      const beforeMemoCheck = counts.SafeMarkdownOutput;
      await act(async () => {
        triggerStandaloneParentRender?.();
      });
      assert.equal(
        counts.SafeMarkdownOutput - beforeMemoCheck,
        0,
        "SafeMarkdown must skip re-render when children text is unchanged",
      );

      // Acceptance criteria: When isSpeaking toggles, CopilotSessionProvider and
      // RecorderTranscriber update while MainPage and AskChatProvider do not re-render.
      const beforeSpeaking = { ...counts };
      await act(async () => {
        dgCallbacks.onSpeechActivity?.(true);
      });
      await act(async () => {
        dgCallbacks.onSpeechActivity?.(false);
      });

      assert.equal(
        counts.CopilotSessionProvider - beforeSpeaking.CopilotSessionProvider,
        2,
        "CopilotSessionProvider should update on isSpeaking toggles",
      );
      assert.equal(
        counts.RecorderTranscriber - beforeSpeaking.RecorderTranscriber,
        2,
        "RecorderTranscriber should update on isSpeaking toggles",
      );
      assert.equal(
        counts.MainPage - beforeSpeaking.MainPage,
        0,
        "MainPage must not re-render on isSpeaking toggles",
      );
      assert.equal(
        counts.AskChatProvider - beforeSpeaking.AskChatProvider,
        0,
        "AskChatProvider must not re-render on isSpeaking toggles",
      );

      // Acceptance criteria: When errorMessage changes, MainPage displays AlertBanner
      // and dismisses it cleanly through dismissError.
      await act(async () => {
        dgCallbacks.onError("Microphone permission denied");
      });
      assert.ok(
        container.textContent.includes("Microphone permission denied"),
        "MainPage should render AlertBanner with errorMessage",
      );

      const alertEl = container.findByAttribute("role", "alert");
      assert.ok(alertEl, "AlertBanner with role='alert' should be rendered");
      assert.ok(
        alertEl.textContent.includes("Dismiss"),
        "AlertBanner should render a Dismiss button",
      );

      // Verify stable action getters read the latest transcript without subscribing.
      assert.ok(actions.getTranscribedText().includes("word20"));
      assert.equal(actions.getTranscriptionSegments().length, 1);

      await act(async () => {
        actions.dismissError();
      });
      assert.ok(
        !container.textContent.includes("Microphone permission denied"),
        "AlertBanner should disappear after dismissError",
      );
      assert.equal(
        container.findByAttribute("role", "alert"),
        null,
        "AlertBanner should be unmounted after dismissError",
      );
    } finally {
      try {
        await act(async () => {
          root.unmount();
        });
      } finally {
        activeDeepgramCallbacks = null;
        suiteMocksActive = false;
        restoreMiniDomGlobals();
      }
    }
  });
});

interface MockAudioNode {
  connectedTo: unknown[];
  disconnectCalls: number;
  throwOnDisconnect: boolean;
  connect: (dest: unknown) => void;
  disconnect: () => void;
}

interface MockBandpassNode extends MockAudioNode {
  type: string;
  frequency: { value: number };
  Q: { value: number };
}

interface MockAnalyserNode extends MockAudioNode {
  fftSize: number;
  smoothingTimeConstant: number;
  fillBuffer: (buf: Uint8Array) => void;
  getByteTimeDomainData: (buf: Uint8Array) => void;
}

interface MockAudioContextInstance {
  state: AudioContextState;
  resumeCalls: number;
  closeCalls: number;
  source: (MockAudioNode & { stream: MediaStream }) | null;
  bandpass: MockBandpassNode | null;
  analyser: MockAnalyserNode | null;
}

function createMockAudioContextHarness(options?: {
  initialState?: AudioContextState;
  throwOnCreateAnalyser?: boolean;
  throwOnConstruct?: boolean;
}) {
  const contexts: MockAudioContextInstance[] = [];

  class FakeAudioContext {
    state: AudioContextState = options?.initialState ?? "suspended";
    resumeCalls = 0;
    closeCalls = 0;
    source: (MockAudioNode & { stream: MediaStream }) | null = null;
    bandpass: MockBandpassNode | null = null;
    analyser: MockAnalyserNode | null = null;

    constructor() {
      if (options?.throwOnConstruct) {
        throw new Error("AudioContext construction failed");
      }
      contexts.push(this);
    }

    resume() {
      this.resumeCalls++;
      this.state = "running";
      return Promise.resolve();
    }

    close() {
      this.closeCalls++;
      this.state = "closed";
      return Promise.resolve();
    }

    createMediaStreamSource(stream: MediaStream) {
      const node: MockAudioNode & { stream: MediaStream } = {
        stream,
        connectedTo: [],
        disconnectCalls: 0,
        throwOnDisconnect: false,
        connect(dest: unknown) {
          this.connectedTo.push(dest);
        },
        disconnect() {
          this.disconnectCalls++;
          if (this.throwOnDisconnect) {
            throw new Error("source disconnect error");
          }
        },
      };
      this.source = node;
      return node as unknown as MediaStreamAudioSourceNode;
    }

    createBiquadFilter() {
      const node: MockBandpassNode = {
        type: "",
        frequency: { value: 0 },
        Q: { value: 0 },
        connectedTo: [],
        disconnectCalls: 0,
        throwOnDisconnect: false,
        connect(dest: unknown) {
          this.connectedTo.push(dest);
        },
        disconnect() {
          this.disconnectCalls++;
          if (this.throwOnDisconnect) {
            throw new Error("bandpass disconnect error");
          }
        },
      };
      this.bandpass = node;
      return node as unknown as BiquadFilterNode;
    }

    createAnalyser() {
      if (options?.throwOnCreateAnalyser) {
        throw new Error("createAnalyser failed");
      }
      const node: MockAnalyserNode = {
        fftSize: 2048,
        smoothingTimeConstant: 0.8,
        connectedTo: [],
        disconnectCalls: 0,
        throwOnDisconnect: false,
        fillBuffer: (buf: Uint8Array) => {
          buf.fill(128);
        },
        connect(dest: unknown) {
          this.connectedTo.push(dest);
        },
        disconnect() {
          this.disconnectCalls++;
          if (this.throwOnDisconnect) {
            throw new Error("analyser disconnect error");
          }
        },
        getByteTimeDomainData(buf: Uint8Array) {
          this.fillBuffer(buf);
        },
      };
      this.analyser = node;
      return node as unknown as AnalyserNode;
    }
  }

  return { FakeAudioContext, contexts };
}

function installFakeIntervals() {
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  let nextId = 1;
  const intervals = new Map<number, { cb: () => void; ms: number }>();

  globalThis.setInterval = ((cb: () => void, ms?: number) => {
    const id = nextId++;
    intervals.set(id, { cb, ms: ms ?? 0 });
    return id as unknown as ReturnType<typeof setInterval>;
  }) as typeof setInterval;

  globalThis.clearInterval = ((id: ReturnType<typeof setInterval>) => {
    intervals.delete(id as unknown as number);
  }) as typeof clearInterval;

  return {
    intervals,
    tickAll: () => {
      for (const entry of Array.from(intervals.values())) {
        entry.cb();
      }
    },
    restore: () => {
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
    },
  };
}

describe("TranscriptionContext Web Audio level monitors", () => {
  it("monitors system and mic levels with 0.02 delta gating, mute reset, 900ms silence hangover, and full cleanup", async () => {
    installMiniDomGlobals();
    suiteMocksActive = true;
    activeDeepgramCallbacks = null;
    memoryStorage.clear();

    const { FakeAudioContext, contexts } = createMockAudioContextHarness({
      initialState: "suspended",
    });
    const fakeIntervals = installFakeIntervals();
    const realDateNow = Date.now;
    let fakeNow = 1_000_000;
    Date.now = () => fakeNow;

    const win = miniWindow as unknown as Record<string, unknown>;
    const prevAudioContext = win.AudioContext;
    win.AudioContext = FakeAudioContext;

    const container = miniDocument.createElement("div");
    miniDocument.body.appendChild(container);
    const root: Root = createRoot(container as unknown as HTMLElement);

    let actionsRef: ReturnType<typeof useTranscriptionActions> | null = null;
    let latestAudioLevel = 0;
    let audioLevelRenderCount = 0;
    let latestMicAudioLevel = 0;
    let micLevelRenderCount = 0;
    let latestSpeaking = false;
    let latestUtteranceSeq = 0;

    function SystemLevelReader() {
      latestAudioLevel = useAudioLevel();
      audioLevelRenderCount++;
      return null;
    }

    function MicLevelReader() {
      latestMicAudioLevel = useMicAudioLevel();
      micLevelRenderCount++;
      return null;
    }

    function SpeakingAndDataReader() {
      latestSpeaking = useTranscriptionSpeaking().isSpeaking;
      latestUtteranceSeq = useTranscriptionData().utteranceSeq;
      return null;
    }

    function ActionsCapture() {
      actionsRef = useTranscriptionActions();
      return null;
    }

    try {
      await act(async () => {
        root.render(
          <TranscriptionProvider>
            <ActionsCapture />
            <SystemLevelReader />
            <MicLevelReader />
            <SpeakingAndDataReader />
          </TranscriptionProvider>,
        );
      });

      assert.ok(actionsRef);
      const actions = actionsRef as ReturnType<typeof useTranscriptionActions>;

      await act(async () => {
        await actions.startSession();
      });

      assert.ok(activeDeepgramCallbacks);
      const dg = activeDeepgramCallbacks as DeepgramSessionCallbacks;

      // Seed a pending interviewer segment so silence hangover can bump utteranceSeq.
      await act(async () => {
        dg.onSegment({
          id: "seg-1",
          text: "Walk me through your architecture",
          words: [],
          startTime: 0,
          endTime: 1,
          isFinal: true,
          speaker: 0,
          timestamp: "2026-01-01T00:00:00.000Z",
        });
      });

      const systemStream = { id: "sys-stream" } as unknown as MediaStream;
      const micStream = { id: "mic-stream" } as unknown as MediaStream;

      await act(async () => {
        dg.onMediaStream?.(systemStream);
        dg.onMicMediaStream?.(micStream);
      });

      // Verify both AudioContexts were created, resumed, and wired properly.
      assert.equal(contexts.length, 2);
      const [sysCtx, micCtx] = contexts;

      assert.equal(sysCtx.resumeCalls, 1);
      assert.equal(sysCtx.source?.stream, systemStream);
      assert.ok(
        sysCtx.bandpass,
        "system monitor should create bandpass filter",
      );
      assert.equal(sysCtx.bandpass.type, "bandpass");
      assert.equal(sysCtx.bandpass.frequency.value, 1100);
      assert.equal(sysCtx.bandpass.Q.value, 0.7);
      assert.ok(sysCtx.analyser);
      assert.equal(sysCtx.analyser.fftSize, 512);
      assert.equal(sysCtx.analyser.smoothingTimeConstant, 0.25);
      assert.deepEqual(sysCtx.source?.connectedTo, [sysCtx.bandpass]);
      assert.deepEqual(sysCtx.bandpass.connectedTo, [sysCtx.analyser]);

      assert.equal(micCtx.resumeCalls, 1);
      assert.equal(micCtx.source?.stream, micStream);
      assert.equal(micCtx.bandpass, null, "mic monitor should omit bandpass");
      assert.ok(micCtx.analyser);
      assert.equal(micCtx.analyser.fftSize, 512);
      assert.equal(micCtx.analyser.smoothingTimeConstant, 0.25);
      assert.deepEqual(micCtx.source?.connectedTo, [micCtx.analyser]);

      // Both monitors poll on 60ms intervals.
      assert.equal(fakeIntervals.intervals.size, 2);
      for (const entry of fakeIntervals.intervals.values()) {
        assert.equal(entry.ms, 60);
      }

      // Loud speech on system (byte 138 => rms 10/128, display = 45/128 = 0.3515625)
      // and moderate signal on mic (byte 134 => rms 6/128, display = 27/128 = 0.2109375).
      sysCtx.analyser.fillBuffer = (buf) => buf.fill(138);
      micCtx.analyser.fillBuffer = (buf) => buf.fill(134);

      await act(async () => {
        fakeIntervals.tickAll();
      });

      assert.ok(Math.abs(latestAudioLevel - 45 / 128) < 1e-6);
      assert.ok(Math.abs(latestMicAudioLevel - 27 / 128) < 1e-6);
      assert.equal(latestSpeaking, true);
      assert.equal(latestUtteranceSeq, 0);

      // 0.02 delta gate: small change (< 0.02) on both channels must NOT trigger updates.
      const sysRendersBeforeSmallDelta = audioLevelRenderCount;
      const micRendersBeforeSmallDelta = micLevelRenderCount;
      sysCtx.analyser.fillBuffer = (buf) => {
        buf.fill(138);
        for (let i = 0; i < 12; i++) buf[i] = 137;
      };
      micCtx.analyser.fillBuffer = (buf) => {
        buf.fill(134);
        for (let i = 0; i < 12; i++) buf[i] = 133;
      };

      fakeNow += 60;
      await act(async () => {
        fakeIntervals.tickAll();
      });

      assert.equal(audioLevelRenderCount, sysRendersBeforeSmallDelta);
      assert.equal(micLevelRenderCount, micRendersBeforeSmallDelta);

      // Drop system level below SPEECH_THRESHOLD (0.045) to 4.5/128 ≈ 0.03515625.
      // Delta from 0.3515625 is > 0.02 so audioLevel updates, but < 900ms elapsed so still speaking.
      sysCtx.analyser.fillBuffer = (buf) => buf.fill(129);
      fakeNow += 60;
      await act(async () => {
        fakeIntervals.tickAll();
      });

      assert.ok(Math.abs(latestAudioLevel - 4.5 / 128) < 1e-6);
      assert.equal(latestSpeaking, true);
      assert.equal(latestUtteranceSeq, 0);

      // Advance 899ms (total 899ms since last speech): still in silence hangover.
      const sysRendersBeforeHangover = audioLevelRenderCount;
      fakeNow += 839; // 60 + 839 = 899ms since last speech tick
      await act(async () => {
        fakeIntervals.tickAll();
      });
      assert.equal(latestSpeaking, true);
      assert.equal(latestUtteranceSeq, 0);
      assert.equal(
        audioLevelRenderCount,
        sysRendersBeforeHangover,
        "0.02 delta gate should skip level updates when level is steady",
      );

      // Advance 1 more ms (900ms total): delta gate STILL skips onLevel,
      // but onSample MUST still run and expire the 900ms silence hangover.
      fakeNow += 1;
      await act(async () => {
        fakeIntervals.tickAll();
      });
      assert.equal(audioLevelRenderCount, sysRendersBeforeHangover);
      assert.equal(latestSpeaking, false);
      assert.equal(latestUtteranceSeq, 1);

      // Exact zero drop bypasses the 0.02 delta gate when previous level is non-zero (< 0.02).
      // Set mic level to 129 (~0.035) then drop to silence (128 => 0).
      micCtx.analyser.fillBuffer = (buf) => buf.fill(129);
      await act(async () => {
        fakeIntervals.tickAll();
      });
      assert.ok(Math.abs(latestMicAudioLevel - 4.5 / 128) < 1e-6);
      micCtx.analyser.fillBuffer = (buf) => buf.fill(128);
      await act(async () => {
        fakeIntervals.tickAll();
      });
      assert.equal(latestMicAudioLevel, 0);

      // Resume speech on system, then mute via toggleSystemChannel:
      // level and isSpeaking must reset to 0 / false and stay 0 on subsequent ticks.
      sysCtx.analyser.fillBuffer = (buf) => buf.fill(138);
      fakeNow += 60;
      await act(async () => {
        fakeIntervals.tickAll();
      });
      assert.equal(latestSpeaking, true);
      assert.ok(latestAudioLevel > 0.3);

      await act(async () => {
        actions.toggleSystemChannel();
      });
      assert.equal(latestAudioLevel, 0);
      assert.equal(latestSpeaking, false);

      // Tick while muted: analyser still has loud data, but level/speaking remain reset.
      fakeNow += 60;
      await act(async () => {
        fakeIntervals.tickAll();
      });
      assert.equal(latestAudioLevel, 0);
      assert.equal(latestSpeaking, false);

      // Unmute and confirm speech resumes immediately because internal state reset while muted.
      await act(async () => {
        actions.toggleSystemChannel();
      });
      fakeNow += 60;
      await act(async () => {
        fakeIntervals.tickAll();
      });
      assert.ok(Math.abs(latestAudioLevel - 45 / 128) < 1e-6);
      assert.equal(latestSpeaking, true);

      // Verify separate try blocks on disconnect: even if source.disconnect throws,
      // bandpass, analyser, and ctx.close() still run.
      sysCtx.source.throwOnDisconnect = true;
      await act(async () => {
        actions.stopSession();
      });

      assert.equal(fakeIntervals.intervals.size, 0);
      assert.equal(sysCtx.source.disconnectCalls, 1);
      assert.equal(sysCtx.bandpass.disconnectCalls, 1);
      assert.equal(sysCtx.analyser.disconnectCalls, 1);
      assert.equal(sysCtx.closeCalls, 1);
      assert.equal(micCtx.source.disconnectCalls, 1);
      assert.equal(micCtx.analyser.disconnectCalls, 1);
      assert.equal(micCtx.closeCalls, 1);
      assert.equal(latestAudioLevel, 0);
      assert.equal(latestMicAudioLevel, 0);
      assert.equal(latestSpeaking, false);
    } finally {
      try {
        await act(async () => {
          root.unmount();
        });
      } finally {
        Date.now = realDateNow;
        fakeIntervals.restore();
        if (prevAudioContext === undefined) {
          delete win.AudioContext;
        } else {
          win.AudioContext = prevAudioContext;
        }
        activeDeepgramCallbacks = null;
        suiteMocksActive = false;
        restoreMiniDomGlobals();
      }
    }
  });

  it("supports webkitAudioContext fallback and cleans up partial contexts on setup errors", async () => {
    installMiniDomGlobals();
    suiteMocksActive = true;
    activeDeepgramCallbacks = null;
    memoryStorage.clear();

    const fakeIntervals = installFakeIntervals();
    const win = miniWindow as unknown as Record<string, unknown>;
    const prevAudioContext = win.AudioContext;
    const prevWebkitAudioContext = win.webkitAudioContext;

    const container = miniDocument.createElement("div");
    miniDocument.body.appendChild(container);
    const root: Root = createRoot(container as unknown as HTMLElement);

    let actionsRef: ReturnType<typeof useTranscriptionActions> | null = null;
    let latestMicLevel = 0;

    function MicReader() {
      latestMicLevel = useMicAudioLevel();
      return null;
    }

    function ActionsCapture() {
      actionsRef = useTranscriptionActions();
      return null;
    }

    try {
      await act(async () => {
        root.render(
          <TranscriptionProvider>
            <ActionsCapture />
            <MicReader />
          </TranscriptionProvider>,
        );
      });

      assert.ok(actionsRef);
      const actions = actionsRef as ReturnType<typeof useTranscriptionActions>;
      await act(async () => {
        await actions.startSession();
      });

      assert.ok(activeDeepgramCallbacks);
      const dg = activeDeepgramCallbacks as DeepgramSessionCallbacks;

      // 1. Missing AudioContext & null stream gracefully no-op.
      delete win.AudioContext;
      delete win.webkitAudioContext;
      await act(async () => {
        dg.onMediaStream?.(null);
        dg.onMicMediaStream?.({ id: "mic-1" } as unknown as MediaStream);
      });
      assert.equal(fakeIntervals.intervals.size, 0);

      // 2. Setup error after creating AudioContext closes partial context and leaves no timer.
      const failingHarness = createMockAudioContextHarness({
        throwOnCreateAnalyser: true,
      });
      win.AudioContext = failingHarness.FakeAudioContext;
      await act(async () => {
        dg.onMediaStream?.({ id: "sys-fail" } as unknown as MediaStream);
      });
      assert.equal(failingHarness.contexts.length, 1);
      assert.equal(failingHarness.contexts[0].source?.disconnectCalls, 1);
      assert.equal(failingHarness.contexts[0].bandpass?.disconnectCalls, 1);
      assert.equal(failingHarness.contexts[0].closeCalls, 1);
      assert.equal(fakeIntervals.intervals.size, 0);

      // 3. webkitAudioContext fallback works when AudioContext is undefined.
      delete win.AudioContext;
      const webkitHarness = createMockAudioContextHarness({
        initialState: "running",
      });
      win.webkitAudioContext = webkitHarness.FakeAudioContext;
      await act(async () => {
        dg.onMicMediaStream?.({ id: "mic-webkit" } as unknown as MediaStream);
      });
      assert.equal(webkitHarness.contexts.length, 1);
      assert.equal(webkitHarness.contexts[0].resumeCalls, 0);
      assert.ok(webkitHarness.contexts[0].analyser);
      webkitHarness.contexts[0].analyser.fillBuffer = (buf) => buf.fill(138);
      await act(async () => {
        fakeIntervals.tickAll();
      });
      assert.ok(Math.abs(latestMicLevel - 45 / 128) < 1e-6);

      await act(async () => {
        actions.stopSession();
      });
      assert.equal(webkitHarness.contexts[0].closeCalls, 1);
      assert.equal(fakeIntervals.intervals.size, 0);
    } finally {
      try {
        await act(async () => {
          root.unmount();
        });
      } finally {
        fakeIntervals.restore();
        if (prevAudioContext === undefined) {
          delete win.AudioContext;
        } else {
          win.AudioContext = prevAudioContext;
        }
        if (prevWebkitAudioContext === undefined) {
          delete win.webkitAudioContext;
        } else {
          win.webkitAudioContext = prevWebkitAudioContext;
        }
        activeDeepgramCallbacks = null;
        suiteMocksActive = false;
        restoreMiniDomGlobals();
      }
    }
  });
});
