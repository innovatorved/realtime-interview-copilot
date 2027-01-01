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
  hidden = false;
  visibilityState: "visible" | "hidden" = "visible";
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

  dispatchEvent(event: { type: string }): boolean {
    const set = this.listeners.get(event.type);
    if (set) {
      for (const fn of set) fn(event);
    }
    return true;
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
let persistSegmentsCallCount = 0;
let lastPersistedSegments: TranscriptionSegment[] = [];
let markDirtyCallCount = 0;
let clearPersistedCallCount = 0;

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
      reconnectAudio: async () => {},
      setMicDeviceId: async () => {},
      setPauseTimingPreset: () => {},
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
      return;
    }
    persistSegmentsCallCount++;
    lastPersistedSegments = segments;
  },
  clearPersistedSegments: () => {
    if (!suiteMocksActive) {
      realTranscriptPersistence.clearPersistedSegments();
      return;
    }
    clearPersistedCallCount++;
  },
  createDeferredPersistScheduler: (
    ...args: Parameters<
      typeof realTranscriptPersistence.createDeferredPersistScheduler
    >
  ) =>
    suiteMocksActive
      ? {
          markDirtyAndSchedule: () => {
            markDirtyCallCount++;
          },
          flushNow: () => {},
          cancel: () => {},
          hasPendingWork: () => false,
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
          supportingDocs: [],
          setInterviewNotes: () => {},
          setJobDescription: () => {},
          setResumeParsed: () => {},
          clearResume: () => {},
          addSupportingDoc: () => null,
          updateSupportingDoc: () => {},
          toggleSupportingDoc: () => {},
          removeSupportingDoc: () => {},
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
          "copilot" | "mock" | "ask-ai" | "notes" | "settings"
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

  it("does not trigger persistence or clone finalizedSegments on interim updates, while scheduling persistence immediately on finals", async () => {
    suiteMocksActive = true;
    persistSegmentsCallCount = 0;
    lastPersistedSegments = [];
    markDirtyCallCount = 0;
    clearPersistedCallCount = 0;
    installMiniDomGlobals();
    const container = miniDocument.createElement("div");
    miniDocument.body.appendChild(container);
    const root: Root = createRoot(container as unknown as HTMLElement);
    try {
      const actionsBox: {
        current: ReturnType<typeof useTranscriptionActions> | null;
      } = { current: null };
      const dataBox: {
        current: ReturnType<typeof useTranscriptionData> | null;
      } = { current: null };

      function Probe() {
        actionsBox.current = useTranscriptionActions();
        dataBox.current = useTranscriptionData();
        return null;
      }

      await act(async () => {
        root.render(
          React.createElement(
            TranscriptionProvider,
            null,
            React.createElement(Probe),
          ),
        );
      });

      assert.ok(actionsBox.current);
      const actions = actionsBox.current;
      await act(async () => {
        await actions.startSession();
      });
      assert.ok(activeDeepgramCallbacks);
      const dgCallbacks = activeDeepgramCallbacks as DeepgramSessionCallbacks;

      // Seed 50 finalized segments.
      for (let i = 0; i < 50; i++) {
        await act(async () => {
          dgCallbacks.onTranscribedText((prev) =>
            prev ? `${prev} final-${i}` : `final-${i}`,
          );
          dgCallbacks.onSegment({
            id: `seg-final-${i}`,
            text: `final-${i}`,
            words: [],
            startTime: i,
            endTime: i + 0.5,
            audioChannel: i % 2 === 0 ? "system" : "mic",
            speakerRole: i % 2 === 0 ? "interviewer" : "candidate",
            isFinal: true,
            timestamp: "2026-01-01T00:00:00.000Z",
          });
        });
      }

      assert.equal(markDirtyCallCount, 50);
      assert.ok(dataBox.current);
      const finalizedRefBefore = dataBox.current.finalizedSegments;
      assert.equal(finalizedRefBefore.length, 50);

      // Reset persistence counters before firing 40 dual-channel interim updates.
      markDirtyCallCount = 0;
      persistSegmentsCallCount = 0;

      for (let i = 0; i < 40; i++) {
        const isMic = i % 2 === 1;
        await act(async () => {
          if (!isMic) {
            dgCallbacks.onInterimText?.(`partial system ${i}`);
          }
          dgCallbacks.onSegment({
            id: isMic ? "seg-interim-mic" : "seg-interim-sys",
            text: isMic ? `partial mic ${i}` : `partial system ${i}`,
            words: [],
            startTime: 60 + (isMic ? 1 : 0),
            endTime: 60 + i * 0.1,
            audioChannel: isMic ? "mic" : "system",
            speakerRole: isMic ? "candidate" : "interviewer",
            isFinal: false,
            timestamp: "2026-01-01T00:00:00.000Z",
          });
        });
      }

      assert.ok(dataBox.current);
      assert.equal(
        dataBox.current.finalizedSegments,
        finalizedRefBefore,
        "finalizedSegments reference must remain identical across interim updates",
      );
      assert.equal(
        markDirtyCallCount,
        0,
        "interim updates must not schedule deferred persistence",
      );
      assert.equal(
        persistSegmentsCallCount,
        0,
        "interim updates must not trigger persistSegments",
      );
      assert.equal(dataBox.current.interimSystemText, "partial system 38");
      assert.equal(
        dataBox.current.interimSegments.system?.text,
        "partial system 38",
      );
      assert.equal(dataBox.current.interimSegments.mic?.text, "partial mic 39");

      // Finalizing system clears system interim slot and schedules persistence immediately
      // while leaving the active mic interim slot intact.
      await act(async () => {
        dgCallbacks.onInterimText?.("");
        dgCallbacks.onTranscribedText((prev) => `${prev} system finalized`);
        dgCallbacks.onSegment({
          id: "seg-interim-sys",
          text: "system finalized",
          words: [],
          startTime: 60,
          endTime: 65,
          audioChannel: "system",
          speakerRole: "interviewer",
          isFinal: true,
          timestamp: "2026-01-01T00:00:00.000Z",
        });
      });

      assert.ok(dataBox.current);
      assert.equal(markDirtyCallCount, 1);
      assert.equal(dataBox.current.finalizedSegments.length, 51);
      assert.equal(dataBox.current.interimSegments.system, null);
      assert.equal(dataBox.current.interimSystemText, "");
      assert.equal(dataBox.current.interimSegments.mic?.text, "partial mic 39");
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

  it("preserves getTranscriptionSegments, getTranscribedText, restoreSegments, clearTranscription, answerCursorIndex, and utteranceSeq across system and mic channels", async () => {
    suiteMocksActive = true;
    persistSegmentsCallCount = 0;
    lastPersistedSegments = [];
    markDirtyCallCount = 0;
    clearPersistedCallCount = 0;
    installMiniDomGlobals();
    const container = miniDocument.createElement("div");
    miniDocument.body.appendChild(container);
    const root: Root = createRoot(container as unknown as HTMLElement);
    try {
      const actionsBox: {
        current: ReturnType<typeof useTranscriptionActions> | null;
      } = { current: null };
      const dataBox: {
        current: ReturnType<typeof useTranscriptionData> | null;
      } = { current: null };

      function Probe() {
        actionsBox.current = useTranscriptionActions();
        dataBox.current = useTranscriptionData();
        return null;
      }

      await act(async () => {
        root.render(
          React.createElement(
            TranscriptionProvider,
            null,
            React.createElement(Probe),
          ),
        );
      });

      assert.ok(actionsBox.current);
      const actions = actionsBox.current;
      await act(async () => {
        await actions.startSession();
      });
      assert.ok(activeDeepgramCallbacks);
      const dgCallbacks = activeDeepgramCallbacks as DeepgramSessionCallbacks;

      // System final -> Mic final -> System interim -> Mic interim
      await act(async () => {
        dgCallbacks.onTranscribedText(() => "What is consistent hashing?");
        dgCallbacks.onSegment({
          id: "seg-0",
          text: "What is consistent hashing?",
          words: [],
          startTime: 1,
          endTime: 2,
          audioChannel: "system",
          speakerRole: "interviewer",
          isFinal: true,
          timestamp: "2026-01-01T00:00:01.000Z",
        });
      });

      await act(async () => {
        dgCallbacks.onTranscribedText(
          (prev) => `${prev} It maps keys onto a ring.`,
        );
        dgCallbacks.onSegment({
          id: "seg-1",
          text: "It maps keys onto a ring.",
          words: [],
          startTime: 3,
          endTime: 4,
          audioChannel: "mic",
          speakerRole: "candidate",
          isFinal: true,
          timestamp: "2026-01-01T00:00:03.000Z",
        });
      });

      await act(async () => {
        dgCallbacks.onInterimText?.("How do virtual nodes");
        dgCallbacks.onSegment({
          id: "seg-2",
          text: "How do virtual nodes",
          words: [],
          startTime: 5,
          endTime: 5.5,
          audioChannel: "system",
          speakerRole: "interviewer",
          isFinal: false,
          timestamp: "2026-01-01T00:00:05.000Z",
        });
        dgCallbacks.onSegment({
          id: "seg-3",
          text: "They reduce skew",
          words: [],
          startTime: 6,
          endTime: 6.2,
          audioChannel: "mic",
          speakerRole: "candidate",
          isFinal: false,
          timestamp: "2026-01-01T00:00:06.000Z",
        });
      });

      const combined = actions.getTranscriptionSegments();
      assert.deepEqual(
        combined.map((s) => ({
          id: s.id,
          channel: s.audioChannel,
          role: s.speakerRole,
          isFinal: s.isFinal,
        })),
        [
          {
            id: "seg-0",
            channel: "system",
            role: "interviewer",
            isFinal: true,
          },
          { id: "seg-1", channel: "mic", role: "candidate", isFinal: true },
          {
            id: "seg-2",
            channel: "system",
            role: "interviewer",
            isFinal: false,
          },
          { id: "seg-3", channel: "mic", role: "candidate", isFinal: false },
        ],
      );
      assert.equal(
        actions.getTranscribedText(),
        "What is consistent hashing? It maps keys onto a ring. How do virtual nodes",
      );

      // Utterance end bumps utteranceSeq for pending interviewer speech.
      await act(async () => {
        dgCallbacks.onUtteranceEnd?.();
      });
      assert.equal(dataBox.current?.utteranceSeq, 1);

      // markAnsweredUpTo tracks combined length.
      await act(async () => {
        actions.markAnsweredUpTo();
      });
      assert.equal(dataBox.current?.answerCursorIndex, 4);

      // restoreSegments replaces state cleanly and persists finalized segments.
      const restoredInput: TranscriptionSegment[] = [
        {
          id: "restored-0",
          text: "Restored interviewer question",
          words: [],
          startTime: 10,
          endTime: 12,
          audioChannel: "system",
          speakerRole: "interviewer",
          isFinal: true,
          timestamp: "2026-01-01T00:00:10.000Z",
        },
        {
          id: "restored-1",
          text: "Restored candidate reply",
          words: [],
          startTime: 13,
          endTime: 15,
          audioChannel: "mic",
          speakerRole: "candidate",
          isFinal: true,
          timestamp: "2026-01-01T00:00:13.000Z",
        },
      ];

      await act(async () => {
        actions.restoreSegments(restoredInput, {
          answerCursorIndex: 1,
          hasRestoredTranscript: true,
        });
      });

      assert.deepEqual(
        actions.getTranscriptionSegments().map((s) => s.id),
        ["restored-0", "restored-1"],
      );
      assert.equal(
        actions.getTranscribedText(),
        "Restored interviewer question Restored candidate reply",
      );
      assert.equal(dataBox.current?.answerCursorIndex, 1);
      assert.equal(dataBox.current?.hasRestoredTranscript, true);
      assert.equal(lastPersistedSegments.length, 2);

      // clearTranscription resets both finalized and interim state.
      await act(async () => {
        actions.clearTranscription();
      });

      assert.deepEqual(actions.getTranscriptionSegments(), []);
      assert.equal(actions.getTranscribedText(), "");
      assert.equal(dataBox.current?.answerCursorIndex, 0);
      assert.equal(dataBox.current?.interimSegments.system, null);
      assert.equal(dataBox.current?.interimSegments.mic, null);
      assert.ok(clearPersistedCallCount >= 1);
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

  it("renders TranscriptionProvider 0 times across 100 audio level changes while RecorderTranscriber receives every update, shares 1 AudioContext, and runs hidden VAD", async () => {
    installMiniDomGlobals();
    suiteMocksActive = true;
    memoryStorage.clear();
    miniDocument.hidden = false;
    miniDocument.visibilityState = "visible";

    class FakeAnalyser {
      fftSize = 512;
      smoothingTimeConstant = 0;
      amplitude = 0;
      disconnected = false;
      connect() {}
      disconnect() {
        this.disconnected = true;
      }
      getByteTimeDomainData(buf: Uint8Array) {
        const delta = Math.round(this.amplitude * 128);
        buf.fill(Math.max(0, Math.min(255, 128 + delta)));
      }
    }

    class FakeAudioContext {
      static instances: FakeAudioContext[] = [];
      state: AudioContextState = "running";
      closed = false;
      analysers: FakeAnalyser[] = [];

      constructor() {
        FakeAudioContext.instances.push(this);
      }
      async resume() {
        this.state = "running";
      }
      async close() {
        this.closed = true;
        this.state = "closed";
      }
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createBiquadFilter() {
        return {
          type: "bandpass",
          frequency: { value: 0 },
          Q: { value: 0 },
          connect() {},
          disconnect() {},
        };
      }
      createAnalyser() {
        const a = new FakeAnalyser();
        this.analysers.push(a);
        return a;
      }
    }

    const origRaf = globalThis.requestAnimationFrame;
    const origCancelRaf = globalThis.cancelAnimationFrame;
    const origWinAudioCtx = (miniWindow as Record<string, unknown>)
      .AudioContext;

    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const fakeRaf = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    };
    const fakeCancelRaf = (id: number) => {
      rafQueue.delete(id);
    };
    const flushRaf = (ts: number) => {
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) cb(ts);
    };

    (miniWindow as Record<string, unknown>).AudioContext = FakeAudioContext;
    (globalThis as Record<string, unknown>).requestAnimationFrame = fakeRaf;
    (globalThis as Record<string, unknown>).cancelAnimationFrame =
      fakeCancelRaf;

    const container = miniDocument.createElement("div");
    miniDocument.body.appendChild(container);
    const root: Root = createRoot(container as unknown as Element);

    let providerRenders = 0;
    let recorderRenders = 0;
    let latestSystemLevel = 0;
    let latestMicLevel = 0;
    let latestUtteranceSeq = 0;
    let actionsRef: ReturnType<typeof useTranscriptionActions> | null = null;

    const InstrumentedRecorder = instrumentMemoComponent<{ compact?: boolean }>(
      RecorderTranscriber,
      () => {
        recorderRenders += 1;
      },
      "RecorderTranscriber",
    );

    function Harness() {
      actionsRef = useTranscriptionActions();
      const { utteranceSeq } = useTranscriptionData();
      latestUtteranceSeq = utteranceSeq;
      return React.createElement(InstrumentedRecorder);
    }

    function LevelSpy() {
      latestSystemLevel = useAudioLevel();
      latestMicLevel = useMicAudioLevel();
      return null;
    }

    function SpiedTranscriptionProvider({
      children,
    }: {
      children: React.ReactNode;
    }) {
      providerRenders += 1;
      return TranscriptionProvider({ children });
    }

    try {
      await act(async () => {
        root.render(
          React.createElement(
            SpiedTranscriptionProvider,
            null,
            React.createElement(Harness),
            React.createElement(LevelSpy),
          ),
        );
      });

      const actions = actionsRef!;
      await act(async () => {
        await actions.startSession();
      });

      const dgCallbacks = activeDeepgramCallbacks!;
      await act(async () => {
        dgCallbacks.onMediaStream?.({ id: "sys" } as unknown as MediaStream);
        dgCallbacks.onMicMediaStream?.({ id: "mic" } as unknown as MediaStream);
      });

      // Only 1 shared monitor AudioContext for system + mic combined.
      assert.equal(FakeAudioContext.instances.length, 1);
      const sharedCtx = FakeAudioContext.instances[0];
      assert.equal(sharedCtx.analysers.length, 2);

      // Prime speech state once so isSpeaking becomes true before the 100 level changes.
      sharedCtx.analysers[0].amplitude = 0.05;
      sharedCtx.analysers[1].amplitude = 0.05;
      await act(async () => {
        flushRaf(66);
      });

      const providerBefore = providerRenders;
      const recorderBefore = recorderRenders;

      // Drive 100 threshold-crossing audio level changes over 6+ seconds (66ms cadence).
      for (let i = 1; i <= 100; i++) {
        // Alternate well above SPEECH_THRESHOLD and AUDIO_LEVEL_CHANGE_THRESHOLD (0.02).
        const amp = i % 2 === 0 ? 0.06 : 0.16;
        sharedCtx.analysers[0].amplitude = amp;
        sharedCtx.analysers[1].amplitude = amp;
        await act(async () => {
          flushRaf(66 * (i + 1));
        });
      }

      assert.equal(
        providerRenders - providerBefore,
        0,
        "TranscriptionProvider must render 0 times across 100 audio level updates",
      );
      assert.equal(
        recorderRenders - recorderBefore,
        100,
        "RecorderTranscriber must receive every threshold-crossing update",
      );
      assert.ok(latestSystemLevel > 0);
      assert.ok(latestMicLevel > 0);

      // Add a pending interviewer segment so hidden silence hangover bumps utteranceSeq.
      await act(async () => {
        dgCallbacks.onSegment({
          id: "seg-1",
          text: "Can you explain how consistent hashing works?",
          words: [],
          startTime: 0,
          endTime: 1,
          isFinal: true,
          speaker: 0,
          audioChannel: "system",
          speakerRole: "interviewer",
          timestamp: "2026-01-01T00:00:00.000Z",
        });
      });

      const utteranceBeforeHide = latestUtteranceSeq;
      const recorderBeforeHide = recorderRenders;

      // Hide document: rAF must pause, and hidden VAD fallback must trigger utteranceSeq bump after 900ms silence.
      miniDocument.hidden = true;
      miniDocument.visibilityState = "hidden";
      miniDocument.dispatchEvent({ type: "visibilitychange" });
      assert.equal(rafQueue.size, 0, "rAF loop must stop when document.hidden");

      sharedCtx.analysers[0].amplitude = 0;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 1_200));
      });

      assert.equal(
        latestUtteranceSeq,
        utteranceBeforeHide + 1,
        "hidden system VAD must trigger bumpUtteranceSeqIfPending after silence hangover",
      );

      // Resume visibility: rAF resumes and delivers level updates without re-rendering TranscriptionProvider.
      const providerBeforeResume = providerRenders;
      miniDocument.hidden = false;
      miniDocument.visibilityState = "visible";
      miniDocument.dispatchEvent({ type: "visibilitychange" });
      assert.equal(rafQueue.size, 1, "rAF loop must resume when visible");

      sharedCtx.analysers[1].amplitude = 0.2;
      await act(async () => {
        flushRaf(10_000);
      });
      assert.ok(recorderRenders > recorderBeforeHide);
      assert.equal(
        providerRenders - providerBeforeResume,
        0,
        "resumed level updates must not re-render TranscriptionProvider",
      );

      // Stopping session closes the shared AudioContext.
      await act(async () => {
        actions.stopSession();
      });
      assert.equal(sharedCtx.closed, true);
    } finally {
      (miniWindow as Record<string, unknown>).AudioContext = origWinAudioCtx;
      (globalThis as Record<string, unknown>).requestAnimationFrame = origRaf;
      (globalThis as Record<string, unknown>).cancelAnimationFrame =
        origCancelRaf;
      miniDocument.hidden = false;
      miniDocument.visibilityState = "visible";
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

  it("clears stale errorMessage when transitioning from reconnecting to live, and preserves terminal errors on idle", async () => {
    suiteMocksActive = true;
    installMiniDomGlobals();
    const container = miniDocument.createElement("div");
    miniDocument.body.appendChild(container);
    const root: Root = createRoot(container as unknown as HTMLElement);
    try {
      let actionsRef: ReturnType<typeof useTranscriptionActions> | null = null;
      let sessionRef: ReturnType<typeof useTranscriptionSession> | null = null;

      function Harness() {
        actionsRef = useTranscriptionActions();
        sessionRef = useTranscriptionSession();
        return React.createElement(
          "div",
          null,
          sessionRef.errorMessage
            ? React.createElement(AlertBanner, {
                message: sessionRef.errorMessage,
                onDismiss: actionsRef.dismissError,
              })
            : null,
        );
      }

      await act(async () => {
        root.render(
          React.createElement(
            TranscriptionProvider,
            null,
            React.createElement(Harness),
          ),
        );
      });

      assert.ok(actionsRef);
      const actions = actionsRef as ReturnType<typeof useTranscriptionActions>;
      await act(async () => {
        await actions.startSession();
      });
      assert.ok(activeDeepgramCallbacks);
      const dgCallbacks = activeDeepgramCallbacks as DeepgramSessionCallbacks;

      // Transient error during reconnecting (e.g. sliced OpenAI STT upload failure).
      await act(async () => {
        dgCallbacks.onState("reconnecting");
        dgCallbacks.onError("Transcription request failed (HTTP 500).");
      });
      assert.equal(
        (sessionRef as unknown as ReturnType<typeof useTranscriptionSession>)
          .sessionState,
        "reconnecting",
      );
      assert.equal(
        (sessionRef as unknown as ReturnType<typeof useTranscriptionSession>)
          .errorMessage,
        "Transcription request failed (HTTP 500).",
      );
      assert.ok(
        container.findByAttribute("role", "alert"),
        "AlertBanner should be visible during reconnecting error",
      );

      // Recovering to live clears the stale error banner automatically.
      await act(async () => {
        dgCallbacks.onState("live");
      });
      assert.equal(
        (sessionRef as unknown as ReturnType<typeof useTranscriptionSession>)
          .sessionState,
        "live",
      );
      assert.equal(
        (sessionRef as unknown as ReturnType<typeof useTranscriptionSession>)
          .errorMessage,
        null,
        "errorMessage must be cleared to null when returning to live",
      );
      assert.equal(
        container.findByAttribute("role", "alert"),
        null,
        "AlertBanner should be unmounted after returning to live",
      );

      // Terminal error followed by idle teardown must keep errorMessage visible.
      const terminalMsg =
        "Transcription connection lost and recording stopped. Click Start to record again.";
      await act(async () => {
        dgCallbacks.onError(terminalMsg);
        dgCallbacks.onState("idle");
      });
      assert.equal(
        (sessionRef as unknown as ReturnType<typeof useTranscriptionSession>)
          .sessionState,
        "idle",
      );
      assert.equal(
        (sessionRef as unknown as ReturnType<typeof useTranscriptionSession>)
          .errorMessage,
        terminalMsg,
        "terminal errorMessage must remain visible after transitioning to idle",
      );
      assert.ok(
        container.findByAttribute("role", "alert"),
        "AlertBanner should remain mounted on idle terminal failure",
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
