import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { APP_SESSION_KEYS } from "@/lib/app-session-storage";
import { notifyLogout } from "@/lib/auth-events";
import type { UserInterviewContext } from "@/lib/types";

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
  disabled = false;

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

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
}

const sessionStore = createMemoryStorage();
const localStore = createMemoryStorage();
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
  sessionStorage: sessionStore,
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
  sessionStorage: sessionStore,
  localStorage: localStore,
  navigator: miniWindow.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
});

// ---------------------------------------------------------------------------
// Module mocks (leaf modules only; never mock InterviewContextProvider itself)
// ---------------------------------------------------------------------------
type MockSession = {
  data: {
    user: { id: string; approved: boolean };
  } | null;
};

let currentSession: MockSession = {
  data: { user: { id: "user-1", approved: true } },
};

type FetchCall = {
  url: string;
  method: string;
  body?: string;
};

let fetchCalls: FetchCall[] = [];
let ricFetchImpl: (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response> = async () =>
  new Response(
    JSON.stringify({
      context: {
        interviewNotes: null,
        resumeText: null,
        resumeFileName: null,
        jobDescription: null,
        updatedAt: null,
      },
    }),
    { status: 200 },
  );

let capturedAlertProps: {
  message: string;
  action?: ReactNode;
} | null = null;

let copilotSubmitMockState = {
  completion: "",
  setCompletion: () => {},
  isLoading: false,
  activeFlag: null as string | null,
  error: null as Error | null,
  setError: () => {},
  generate: async () => {},
  submit: async () => {},
  submitQuestion: async () => {},
  stop: () => {},
  regenerate: async () => {},
  canRegenerate: false,
};

mock.module("@/lib/analytics", () => ({
  trackAnalyticsEvent: () => {},
}));

mock.module("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => currentSession,
  },
  asAppSessionUser: (user?: { id: string; approved?: boolean }) => user,
  isApprovedSessionUser: (user?: { approved?: boolean }) =>
    Boolean(user?.approved),
}));

mock.module("@/lib/ric-fetch", () => ({
  ricFetch: (input: string | URL | Request, init?: RequestInit) => {
    fetchCalls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return ricFetchImpl(input, init);
  },
}));

mock.module("@/components/shell/AlertBanner", () => ({
  AlertBanner: (props: { message: string; action?: ReactNode }) => {
    capturedAlertProps = props;
    return null;
  },
}));

mock.module("@/components/copilot/ContextCard", () => ({
  ContextCard: () => null,
}));
mock.module("@/components/copilot/OutputCard", () => ({
  OutputCard: () => null,
}));
mock.module("@/components/copilot/TranscriptionCard", () => ({
  TranscriptionCard: () => null,
}));
mock.module("@/components/TabContext", () => ({
  useTab: () => ({ compactMode: false }),
}));
mock.module("@/components/AskChatProvider", () => ({
  useSharedAskChat: () => ({ reset: () => {}, messages: [] }),
}));
mock.module("@/components/CopilotSessionProvider", () => ({
  useCopilotSession: () => ({
    autoAnswer: false,
    setAutoAnswer: () => {},
    autoAnswerStatus: "idle",
    focusedQuestion: null,
    setFocusedQuestion: () => {},
    turns: [],
    activeTurnIndex: -1,
    canGoPrevTurn: false,
    canGoNextTurn: false,
    goPrevTurn: () => {},
    goNextTurn: () => {},
    clearTurns: () => {},
  }),
}));
mock.module("@/components/AppBackdropContext", () => ({
  useAppBackdrop: () => ({ isElectron: false }),
}));
mock.module("@/hooks/useClientReady", () => ({
  useClientReady: () => true,
}));
mock.module("@/hooks/useStickToBottom", () => ({
  useStickToBottom: () => ({
    ref: { current: null },
    showLatest: false,
    handleScroll: () => {},
    scrollToLatest: () => {},
  }),
}));
mock.module("@/hooks/useCopilotSubmit", () => ({
  useCopilotSubmit: () => copilotSubmitMockState,
  useAutoAnswer: () => {},
}));

const { InterviewContextProvider, useInterviewContext } = await import(
  "@/components/InterviewContextProvider"
);
const { TranscriptionProvider } = await import(
  "@/components/TranscriptionContext"
);
const { Copilot } = await import("@/components/copilot");

type CtxValue = ReturnType<typeof useInterviewContext>;

function makeContextResponse(
  ctx: Partial<UserInterviewContext>,
  status = 200,
) {
  return new Response(
    JSON.stringify({
      context: {
        interviewNotes: ctx.interviewNotes ?? null,
        resumeText: ctx.resumeText ?? null,
        resumeFileName: ctx.resumeFileName ?? null,
        jobDescription: ctx.jobDescription ?? null,
        updatedAt: ctx.updatedAt ?? "2026-01-01T00:00:00.000Z",
      },
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

async function flushMicrotasks(rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

describe("InterviewContextProvider draft preservation & retry", () => {
  let root: Root | null = null;
  let container: MiniElement;

  beforeEach(() => {
    sessionStore.clear();
    localStore.clear();
    fetchCalls = [];
    capturedAlertProps = null;
    currentSession = { data: { user: { id: "user-1", approved: true } } };
    copilotSubmitMockState = {
      completion: "",
      setCompletion: () => {},
      isLoading: false,
      activeFlag: null,
      error: null,
      setError: () => {},
      generate: async () => {},
      submit: async () => {},
      submitQuestion: async () => {},
      stop: () => {},
      regenerate: async () => {},
      canRegenerate: false,
    };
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

  it("persists local drafts and allows manual save after initial fetchContext fails", async () => {
    ricFetchImpl = async (_url, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return new Response("Internal Server Error", { status: 500 });
      }
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        interviewNotes?: string | null;
        jobDescription?: string | null;
      };
      return makeContextResponse({
        interviewNotes: parsed.interviewNotes ?? null,
        jobDescription: parsed.jobDescription ?? null,
      });
    };

    let latest!: CtxValue;
    function Probe() {
      latest = useInterviewContext();
      return null;
    }

    await act(async () => {
      root!.render(
        React.createElement(
          InterviewContextProvider,
          null,
          React.createElement(Probe),
        ),
      );
      await flushMicrotasks();
    });

    assert.equal(latest.isHydrated, false);
    assert.ok(latest.error, "expected fetchContext error to be set");

    // Edit draft while !isHydrated — should immediately persist to sessionStorage.
    await act(async () => {
      latest.setInterviewNotes("Offline architecture notes");
      latest.setJobDescription("Staff Distributed Systems Engineer");
    });

    const savedDraft = JSON.parse(
      sessionStore.getItem(APP_SESSION_KEYS.interviewDraft) ?? "{}",
    ) as { interviewNotes?: string; jobDescription?: string };
    assert.equal(savedDraft.interviewNotes, "Offline architecture notes");
    assert.equal(savedDraft.jobDescription, "Staff Distributed Systems Engineer");

    // Manual saveContext should succeed even though initial GET failed.
    let ok = false;
    await act(async () => {
      ok = await latest.saveContext();
      await flushMicrotasks();
    });

    assert.equal(ok, true);
    assert.equal(latest.isHydrated, true);
    assert.equal(latest.error, null);
    const patchCalls = fetchCalls.filter((c) => c.method === "PATCH");
    assert.equal(patchCalls.length, 1);
    assert.deepEqual(JSON.parse(patchCalls[0].body ?? "{}"), {
      interviewNotes: "Offline architecture notes",
      resumeText: null,
      resumeFileName: null,
      jobDescription: "Staff Distributed Systems Engineer",
    });
  });

  it("recovers on retry via fetchContext without clobbering dirty local edits", async () => {
    let getAttempt = 0;
    ricFetchImpl = async () => {
      getAttempt++;
      if (getAttempt === 1) {
        return new Response("Unavailable", { status: 503 });
      }
      return makeContextResponse({
        interviewNotes: "Older server notes",
        jobDescription: "Older server JD",
      });
    };

    let latest!: CtxValue;
    function Probe() {
      latest = useInterviewContext();
      return null;
    }

    await act(async () => {
      root!.render(
        React.createElement(
          InterviewContextProvider,
          null,
          React.createElement(Probe),
        ),
      );
      await flushMicrotasks();
    });

    assert.equal(latest.isHydrated, false);
    assert.ok(latest.error);

    await act(async () => {
      latest.setInterviewNotes("Fresh unsaved notes");
    });

    await act(async () => {
      await latest.fetchContext();
      await flushMicrotasks();
    });

    assert.equal(latest.error, null);
    assert.equal(latest.isHydrated, true);
    assert.equal(latest.interviewNotes, "Fresh unsaved notes");
    assert.equal(latest.context.interviewNotes, "Older server notes");
  });

  it("preserves restored dirty local draft during initial server hydration", async () => {
    sessionStore.setItem(
      APP_SESSION_KEYS.interviewDraft,
      JSON.stringify({
        interviewNotes: "Restored unsaved notes",
        resumeText: "Restored resume",
        resumeFileName: "resume.pdf",
        jobDescription: "Restored JD",
      }),
    );

    ricFetchImpl = async () =>
      makeContextResponse({
        interviewNotes: "Server notes",
        resumeText: "Server resume",
        resumeFileName: "old.pdf",
        jobDescription: "Server JD",
      });

    let latest!: CtxValue;
    function Probe() {
      latest = useInterviewContext();
      return null;
    }

    await act(async () => {
      root!.render(
        React.createElement(
          InterviewContextProvider,
          null,
          React.createElement(Probe),
        ),
      );
      await flushMicrotasks();
    });

    assert.equal(latest.isHydrated, true);
    assert.equal(latest.interviewNotes, "Restored unsaved notes");
    assert.equal(latest.resumeText, "Restored resume");
    assert.equal(latest.resumeFileName, "resume.pdf");
    assert.equal(latest.jobDescription, "Restored JD");
    assert.equal(latest.context.interviewNotes, "Server notes");
  });

  it("clears dirty flag when restored local draft matches server snapshot so no redundant PATCH is sent", async () => {
    sessionStore.setItem(
      APP_SESSION_KEYS.interviewDraft,
      JSON.stringify({
        interviewNotes: "Matching notes",
        resumeText: null,
        resumeFileName: null,
        jobDescription: "Matching JD",
      }),
    );

    ricFetchImpl = async () =>
      makeContextResponse({
        interviewNotes: "Matching notes",
        resumeText: null,
        resumeFileName: null,
        jobDescription: "Matching JD",
      });

    let latest!: CtxValue;
    function Probe() {
      latest = useInterviewContext();
      return null;
    }

    await act(async () => {
      root!.render(
        React.createElement(
          InterviewContextProvider,
          null,
          React.createElement(Probe),
        ),
      );
      await flushMicrotasks();
    });

    assert.equal(latest.isHydrated, true);
    assert.equal(latest.interviewNotes, "Matching notes");

    // Calling saveContext should be a no-op returning true (snapshot matches server).
    let ok = false;
    await act(async () => {
      ok = await latest.saveContext();
    });
    assert.equal(ok, true);
    assert.equal(
      fetchCalls.filter((c) => c.method === "PATCH").length,
      0,
      "expected no redundant PATCH when restored draft matches server",
    );
  });

  it("resets local draft and dirty state on logout", async () => {
    ricFetchImpl = async () =>
      makeContextResponse({
        interviewNotes: "Server notes",
      });

    let latest!: CtxValue;
    function Probe() {
      latest = useInterviewContext();
      return null;
    }

    await act(async () => {
      root!.render(
        React.createElement(
          InterviewContextProvider,
          null,
          React.createElement(Probe),
        ),
      );
      await flushMicrotasks();
    });

    await act(async () => {
      latest.setInterviewNotes("Dirty before logout");
    });
    assert.ok(sessionStore.getItem(APP_SESSION_KEYS.interviewDraft));

    await act(async () => {
      notifyLogout();
    });

    assert.equal(latest.interviewNotes, "");
    assert.equal(latest.isHydrated, false);
    assert.equal(sessionStore.getItem(APP_SESSION_KEYS.interviewDraft), null);
  });
});

describe("Copilot AlertBanner context error Retry action", () => {
  let root: Root | null = null;
  let container: MiniElement;

  beforeEach(() => {
    sessionStore.clear();
    localStore.clear();
    fetchCalls = [];
    capturedAlertProps = null;
    currentSession = { data: { user: { id: "user-1", approved: true } } };
    copilotSubmitMockState = {
      completion: "",
      setCompletion: () => {},
      isLoading: false,
      activeFlag: null,
      error: null,
      setError: () => {},
      generate: async () => {},
      submit: async () => {},
      submitQuestion: async () => {},
      stop: () => {},
      regenerate: async () => {},
      canRegenerate: false,
    };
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

  it("renders a Retry button for contextError when error is null, disables while loading, and retries fetchContext", async () => {
    let resolveSecondFetch: ((res: Response) => void) | null = null;
    let attempt = 0;
    ricFetchImpl = () => {
      attempt++;
      if (attempt === 1) {
        return Promise.resolve(new Response("Server error", { status: 500 }));
      }
      return new Promise<Response>((resolve) => {
        resolveSecondFetch = resolve;
      });
    };

    await act(async () => {
      root!.render(
        React.createElement(
          TranscriptionProvider,
          null,
          React.createElement(
            InterviewContextProvider,
            null,
            React.createElement(Copilot, { addInSavedData: () => {} }),
          ),
        ),
      );
      await flushMicrotasks();
    });

    assert.ok(capturedAlertProps, "expected AlertBanner to render");
    const retryBtn = capturedAlertProps.action as ReactElement<{
      disabled?: boolean;
      onClick?: () => void;
      children?: string;
    }>;
    assert.ok(retryBtn, "expected Retry button action for contextError");
    assert.equal(retryBtn.props.children, "Retry");
    assert.equal(retryBtn.props.disabled, false);

    // Click Retry -> triggers second fetchContext, clears error while loading, and succeeds.
    await act(async () => {
      retryBtn.props.onClick?.();
      await flushMicrotasks();
    });
    assert.equal(attempt, 2);

    await act(async () => {
      resolveSecondFetch?.(
        makeContextResponse({ interviewNotes: "Recovered from server" }),
      );
      await flushMicrotasks();
    });

    // After recovery, fetchCalls should have 2 GETs.
    assert.equal(fetchCalls.filter((c) => c.method === "GET").length, 2);
  });

  it("keeps regenerate Retry action when generation error is active", async () => {
    let regenerateCalled = false;
    copilotSubmitMockState.error = new Error("Generation failed");
    copilotSubmitMockState.canRegenerate = true;
    copilotSubmitMockState.regenerate = async () => {
      regenerateCalled = true;
    };

    ricFetchImpl = async () =>
      new Response("Context error", { status: 500 });

    await act(async () => {
      root!.render(
        React.createElement(
          TranscriptionProvider,
          null,
          React.createElement(
            InterviewContextProvider,
            null,
            React.createElement(Copilot, { addInSavedData: () => {} }),
          ),
        ),
      );
      await flushMicrotasks();
    });

    assert.ok(capturedAlertProps);
    assert.equal(capturedAlertProps.message, "Generation failed");
    const retryBtn = capturedAlertProps.action as ReactElement<{
      onClick?: () => void;
    }>;
    assert.ok(retryBtn);
    retryBtn.props.onClick?.();
    assert.equal(regenerateCalled, true);
  });
});
