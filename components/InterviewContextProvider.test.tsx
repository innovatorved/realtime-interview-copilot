import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { APP_SESSION_KEYS } from "@/lib/app-session-storage";
import { notifyLogout } from "@/lib/auth-events";
import type { InterviewProfile } from "@/lib/types";

const { mock } = (await import("bun:test" as string)) as {
  mock: {
    module: (specifier: string, factory: () => Record<string, unknown>) => void;
  };
};

let mockSessionUser: {
  id: string;
  isApproved?: boolean;
  isBanned?: boolean;
} | null = { id: "user-1", isApproved: true };

mock.module("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: mockSessionUser ? { user: mockSessionUser } : null,
    }),
  },
  getStoredSessionToken: () => "test-token",
  clearStoredSessionToken: () => {},
  asAppSessionUser: (user: unknown) =>
    user && typeof user === "object" ? user : undefined,
  isApprovedSessionUser: (user: unknown) => {
    if (!user || typeof user !== "object") return false;
    const u = user as { id?: string; isApproved?: boolean; isBanned?: boolean };
    return Boolean(u.id && !u.isBanned && u.isApproved === true);
  },
}));

const {
  InterviewContextProvider,
  useInterviewContext,
  useInterviewContextSelector,
  useInterviewContextStore,
  useOptionalInterviewContextStore,
} = await import("@/components/InterviewContextProvider");
const { InterviewContextEditor } = await import(
  "@/components/InterviewContextEditor"
);
const { overlayInput } = await import("@/components/compact/compactTextStyles");

// ---------------------------------------------------------------------------
// Minimal DOM & storage harness for React 19 createRoot in Bun test
// (zero mock.module calls to avoid cross-file pollution)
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
  value = "";
  selected = false;
  defaultSelected = false;

  get options(): MiniElement[] {
    return this.children.filter((c) => c.tagName === "OPTION");
  }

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
  setAttributeNS(_ns: string | null, k: string, v: string) {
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
  createElementNS: (ns: string, tag: string) => MiniElement;
  createTextNode: (text: string) => MiniElement;
  createComment: (text: string) => MiniElement;
  addEventListener: () => void;
  removeEventListener: () => void;
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
    removeItem(key: string) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    get length() {
      return map.size;
    },
  };
}

function makeProfile(
  overrides: Partial<InterviewProfile> = {},
): InterviewProfile {
  return {
    id: overrides.id ?? "prof-1",
    name: overrides.name ?? "Default Profile",
    company: overrides.company ?? null,
    stage: overrides.stage ?? null,
    interviewNotes: overrides.interviewNotes ?? null,
    resumeText: overrides.resumeText ?? null,
    resumeFileName: overrides.resumeFileName ?? null,
    jobDescription: overrides.jobDescription ?? null,
    supportingDocs: overrides.supportingDocs ?? [],
    isActive: overrides.isActive ?? true,
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00.000Z",
  };
}

function makeProfilesListResponse(
  profiles: InterviewProfile[],
  activeProfileId: string | null = profiles[0]?.id ?? null,
  status = 200,
) {
  return new Response(
    JSON.stringify({
      profiles,
      activeProfileId,
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

function makeProfileMutationResponse(profile: InterviewProfile, status = 200) {
  return new Response(
    JSON.stringify({
      profile,
      activeProfileId: profile.id,
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

type CtxValue = ReturnType<typeof useInterviewContext>;

describe("InterviewContextProvider draft preservation & retry", () => {
  let root: Root | null = null;
  let container: MiniElement;
  let miniDoc: MiniDocument;
  let sessionStore: ReturnType<typeof createMemoryStorage>;
  let windowListeners: Map<string, Set<EventListener>>;
  let fetchCalls: Array<{ url: string; method: string; body?: string }>;
  let fetchImpl: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;

  const origGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    sessionStorage: globalThis.sessionStorage,
    fetch: globalThis.fetch,
    IS_REACT_ACT_ENVIRONMENT: (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT,
  };

  const dispatchWindowEvent = (type: string) => {
    const handlers = windowListeners.get(type);
    if (!handlers) return;
    for (const fn of handlers) {
      fn({ type } as Event);
    }
  };

  beforeEach(() => {
    sessionStore = createMemoryStorage();
    windowListeners = new Map();
    fetchCalls = [];
    fetchImpl = async () => makeProfilesListResponse([makeProfile()]);

    const g = globalThis as unknown as Record<string, unknown>;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    miniDoc = {
      nodeType: 9,
      documentElement: null as unknown as MiniElement,
      body: null as unknown as MiniElement,
      activeElement: null,
      defaultView: null,
      createElement(tag: string) {
        return new MiniElement(tag, miniDoc);
      },
      createElementNS(_ns: string, tag: string) {
        return new MiniElement(tag, miniDoc);
      },
      createTextNode(text: string) {
        const el = new MiniElement("#text", miniDoc);
        el.nodeType = 3;
        el.textContent = text;
        return el;
      },
      createComment(text: string) {
        const el = new MiniElement("#comment", miniDoc);
        el.nodeType = 8;
        el.textContent = text;
        return el;
      },
      addEventListener() {},
      removeEventListener() {},
    };
    miniDoc.documentElement = new MiniElement("html", miniDoc);
    miniDoc.body = new MiniElement("body", miniDoc);
    miniDoc.documentElement.appendChild(miniDoc.body);

    const mockWindow = {
      document: miniDoc,
      sessionStorage: sessionStore,
      HTMLIFrameElement: class HTMLIFrameElement {},
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener(type: string, fn: EventListener) {
        let set = windowListeners.get(type);
        if (!set) {
          set = new Set();
          windowListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        windowListeners.get(type)?.delete(fn);
      },
      dispatchEvent(event: Event) {
        const handlers = windowListeners.get(event.type);
        if (handlers) {
          for (const fn of handlers) fn(event);
        }
        return true;
      },
    };
    miniDoc.defaultView = mockWindow;

    g.window = mockWindow;
    g.document = miniDoc;
    g.sessionStorage = sessionStore;
    g.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return fetchImpl(input, init);
    };

    mockSessionUser = { id: "user-1", isApproved: true };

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
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = origGlobals.window;
    g.document = origGlobals.document;
    g.navigator = origGlobals.navigator;
    g.sessionStorage = origGlobals.sessionStorage;
    g.fetch = origGlobals.fetch;
    g.IS_REACT_ACT_ENVIRONMENT = origGlobals.IS_REACT_ACT_ENVIRONMENT;
  });

  it("persists local drafts and allows manual save after initial fetchContext fails", async () => {
    fetchImpl = async (_input, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return new Response("Service unavailable", { status: 503 });
      }
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        interviewNotes?: string | null;
        jobDescription?: string | null;
      };
      return makeProfileMutationResponse(
        makeProfile({
          id: "prof-new",
          interviewNotes: parsed.interviewNotes ?? null,
          jobDescription: parsed.jobDescription ?? null,
        }),
      );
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
      latest.setInterviewNotes("Offline draft notes");
      latest.setJobDescription("Offline JD");
    });

    // Flush debounced draft writer via pagehide
    dispatchWindowEvent("pagehide");
    const savedRaw = sessionStore.getItem(APP_SESSION_KEYS.interviewDraft);
    assert.ok(
      savedRaw,
      "expected local draft to be persisted to sessionStorage",
    );
    const savedDraft = JSON.parse(savedRaw) as {
      interviewNotes: string;
      jobDescription: string;
    };
    assert.equal(savedDraft.interviewNotes, "Offline draft notes");
    assert.equal(savedDraft.jobDescription, "Offline JD");

    let ok = false;
    await act(async () => {
      ok = await latest.saveContext();
      await flushMicrotasks();
    });

    assert.equal(ok, true);
    assert.equal(latest.isHydrated, true);
    assert.equal(latest.interviewNotes, "Offline draft notes");
    assert.equal(
      fetchCalls.some((c) => c.method === "POST" || c.method === "PATCH"),
      true,
    );
  });

  it("recovers on retry via fetchContext without clobbering dirty local edits", async () => {
    let attempt = 0;
    fetchImpl = async () => {
      attempt++;
      if (attempt === 1) {
        return new Response("Temporary outage", { status: 503 });
      }
      return makeProfilesListResponse([
        makeProfile({
          id: "prof-1",
          interviewNotes: "Old server notes",
          jobDescription: "Old server JD",
        }),
      ]);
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

    assert.ok(latest.error);

    await act(async () => {
      latest.setInterviewNotes("Unsaved user edit");
    });

    await act(async () => {
      await latest.fetchContext();
      await flushMicrotasks();
    });

    assert.equal(latest.error, null);
    assert.equal(latest.isHydrated, true);
    assert.equal(latest.interviewNotes, "Unsaved user edit");
    assert.equal(latest.context.interviewNotes, "Old server notes");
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

    fetchImpl = async () =>
      makeProfilesListResponse([
        makeProfile({
          interviewNotes: "Server notes",
          resumeText: "Server resume",
          resumeFileName: "old.pdf",
          jobDescription: "Server JD",
        }),
      ]);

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
        activeProfileId: "prof-1",
        name: "Default Profile",
        company: "",
        stage: "",
        interviewNotes: "Matching notes",
        resumeText: null,
        resumeFileName: null,
        jobDescription: "Matching JD",
      }),
    );

    fetchImpl = async () =>
      makeProfilesListResponse([
        makeProfile({
          id: "prof-1",
          interviewNotes: "Matching notes",
          resumeText: null,
          resumeFileName: null,
          jobDescription: "Matching JD",
        }),
      ]);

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
    fetchImpl = async () =>
      makeProfilesListResponse([
        makeProfile({
          interviewNotes: "Server notes",
        }),
      ]);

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
    dispatchWindowEvent("pagehide");
    assert.ok(sessionStore.getItem(APP_SESSION_KEYS.interviewDraft));

    await act(async () => {
      notifyLogout();
    });

    assert.equal(latest.interviewNotes, "");
    assert.equal(latest.isHydrated, false);
    assert.equal(sessionStore.getItem(APP_SESSION_KEYS.interviewDraft), null);
  });

  it("runs zero JSON.stringify calls over resumeText during keystroke edits in interviewNotes and jobDescription", async () => {
    const fiftyKbResume = "R".repeat(50 * 1024);
    fetchImpl = async () =>
      makeProfilesListResponse([
        makeProfile({
          id: "prof-50k",
          interviewNotes: "Initial notes",
          jobDescription: "Initial JD",
          resumeText: fiftyKbResume,
          resumeFileName: "candidate-50kb.pdf",
        }),
      ]);

    let setInterviewNotes!: (v: string) => void;
    let setJobDescription!: (v: string) => void;
    let isSynced = false;

    function EditorProbe() {
      setInterviewNotes = useInterviewContextSelector(
        (s) => s.setInterviewNotes,
      );
      setJobDescription = useInterviewContextSelector(
        (s) => s.setJobDescription,
      );
      isSynced = useInterviewContextSelector((s) => s.isSynced);
      return null;
    }

    await act(async () => {
      root!.render(
        React.createElement(
          InterviewContextProvider,
          null,
          React.createElement(EditorProbe),
        ),
      );
      await flushMicrotasks();
    });

    assert.equal(isSynced, true);

    const origStringify = JSON.stringify;
    let stringifyCalls = 0;
    let resumeStringifyCalls = 0;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls += 1;
      const result = origStringify(...args);
      if (typeof result === "string" && result.includes(fiftyKbResume)) {
        resumeStringifyCalls += 1;
      }
      return result;
    }) as typeof JSON.stringify;

    try {
      for (let i = 1; i <= 20; i++) {
        await act(async () => {
          setInterviewNotes(`Initial notes keystroke ${i}`);
        });
      }
      for (let i = 1; i <= 20; i++) {
        await act(async () => {
          setJobDescription(`Initial JD keystroke ${i}`);
        });
      }
    } finally {
      JSON.stringify = origStringify;
    }

    assert.equal(isSynced, false);
    assert.equal(
      resumeStringifyCalls,
      0,
      "expected zero JSON.stringify calls over 50 KB resumeText on keystrokes",
    );
    assert.equal(
      stringifyCalls,
      0,
      "expected zero synchronous JSON.stringify calls during keystroke edits",
    );
  });

  it("keeps saveContext referentially stable across edits, flushes latest draft fields, and preserves approval gating", async () => {
    const fiftyKbResume = "A".repeat(50 * 1024);
    fetchImpl = async (_input, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return makeProfilesListResponse([
          makeProfile({
            id: "prof-stable",
            interviewNotes: "Start",
            jobDescription: "Start JD",
            resumeText: fiftyKbResume,
            resumeFileName: "resume.pdf",
          }),
        ]);
      }
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        interviewNotes?: string | null;
        jobDescription?: string | null;
        resumeText?: string | null;
        resumeFileName?: string | null;
      };
      return makeProfileMutationResponse(
        makeProfile({
          id: "prof-stable",
          interviewNotes: parsed.interviewNotes ?? null,
          jobDescription: parsed.jobDescription ?? null,
          resumeText: parsed.resumeText ?? null,
          resumeFileName: parsed.resumeFileName ?? null,
        }),
      );
    };

    const observedSaveRefs = new Set<() => Promise<boolean>>();
    let firstSaveContext!: () => Promise<boolean>;
    let setInterviewNotes!: (v: string) => void;
    let setJobDescription!: (v: string) => void;
    let isSynced = false;

    function Probe() {
      const saveContext = useInterviewContextSelector((s) => s.saveContext);
      if (!firstSaveContext) firstSaveContext = saveContext;
      observedSaveRefs.add(saveContext);
      setInterviewNotes = useInterviewContextSelector(
        (s) => s.setInterviewNotes,
      );
      setJobDescription = useInterviewContextSelector(
        (s) => s.setJobDescription,
      );
      isSynced = useInterviewContextSelector((s) => s.isSynced);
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

    for (let i = 1; i <= 5; i++) {
      await act(async () => {
        setInterviewNotes(`Updated notes ${i}`);
        setJobDescription(`Updated JD ${i}`);
      });
    }

    assert.equal(
      observedSaveRefs.size,
      1,
      "saveContext must preserve referential identity across all state updates",
    );
    assert.equal(isSynced, false);

    // Call the initially-captured saveContext reference — it must flush the latest draft.
    let saved = false;
    await act(async () => {
      saved = await firstSaveContext();
      await flushMicrotasks();
    });

    assert.equal(saved, true);
    assert.equal(isSynced, true);
    const patchCall = fetchCalls.find((c) => c.method === "PATCH");
    assert.ok(patchCall, "expected PATCH request to /api/interview-profiles");
    assert.ok(
      patchCall.url.includes("/api/interview-profiles/prof-stable"),
      "expected PATCH against active profile endpoint",
    );
    const sentBody = JSON.parse(patchCall.body ?? "{}") as {
      interviewNotes: string;
      jobDescription: string;
      resumeText: string;
    };
    assert.equal(sentBody.interviewNotes, "Updated notes 5");
    assert.equal(sentBody.jobDescription, "Updated JD 5");
    assert.equal(sentBody.resumeText.length, fiftyKbResume.length);

    // Verify manual approval gating: unapproved user cannot saveContext.
    mockSessionUser = { id: "user-unapproved", isApproved: false };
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
    const patchCountBefore = fetchCalls.filter(
      (c) => c.method === "PATCH" || c.method === "POST",
    ).length;
    await act(async () => {
      setInterviewNotes("Blocked unapproved edit");
    });
    let blockedSave = true;
    await act(async () => {
      blockedSave = await firstSaveContext();
    });
    assert.equal(blockedSave, false);
    assert.equal(
      fetchCalls.filter((c) => c.method === "PATCH" || c.method === "POST")
        .length,
      patchCountBefore,
      "unapproved user must not trigger server mutations",
    );
  });

  it("isolates unrelated selector subscribers from re-rendering on setInterviewNotes keystrokes", async () => {
    const fiftyKbResume = "B".repeat(50 * 1024);
    fetchImpl = async () =>
      makeProfilesListResponse([
        makeProfile({
          id: "prof-iso",
          name: "Staff SWE",
          interviewNotes: "Existing notes",
          jobDescription: "Existing JD",
          resumeText: fiftyKbResume,
          resumeFileName: "resume-50kb.pdf",
        }),
      ]);

    const renders = {
      MainPage: 0,
      TitleBar: 0,
      AskChatProvider: 0,
      ResumePanel: 0,
      ActiveProfilePanel: 0,
      QuestionAssistant: 0,
      SyncBadge: 0,
      NotesEditor: 0,
    };

    let setInterviewNotes!: (v: string) => void;
    let readAskContext!: () => {
      interviewNotes: string;
      resumeText: string | null;
    };

    function MainPageMock() {
      renders.MainPage += 1;
      const saveContext = useInterviewContextSelector((s) => s.saveContext);
      return React.createElement("div", {
        "data-has-save": String(typeof saveContext === "function"),
      });
    }

    function TitleBarMock() {
      renders.TitleBar += 1;
      const saveContext = useInterviewContextSelector((s) => s.saveContext);
      return React.createElement("div", {
        "data-has-save": String(typeof saveContext === "function"),
      });
    }

    function AskChatProviderMock() {
      renders.AskChatProvider += 1;
      const store = useOptionalInterviewContextStore();
      readAskContext = () => {
        const snap = store?.getSnapshot();
        return {
          interviewNotes: snap?.interviewNotes ?? "",
          resumeText: snap?.resumeText ?? null,
        };
      };
      return null;
    }

    function ResumePanelMock() {
      renders.ResumePanel += 1;
      const resumeText = useInterviewContextSelector((s) => s.resumeText);
      return React.createElement("div", null, resumeText?.length ?? 0);
    }

    function ActiveProfilePanelMock() {
      renders.ActiveProfilePanel += 1;
      const activeProfile = useInterviewContextSelector((s) => s.activeProfile);
      return React.createElement("div", null, activeProfile?.name ?? "");
    }

    function QuestionAssistantMock() {
      renders.QuestionAssistant += 1;
      const hasResume = useInterviewContextSelector((s) =>
        Boolean(s.resumeText?.trim()),
      );
      const hasJd = useInterviewContextSelector((s) =>
        Boolean(s.jobDescription.trim()),
      );
      const hasNotes = useInterviewContextSelector((s) =>
        Boolean(s.interviewNotes.trim()),
      );
      return React.createElement(
        "div",
        null,
        `${hasResume}-${hasJd}-${hasNotes}`,
      );
    }

    function SyncBadgeMock() {
      renders.SyncBadge += 1;
      const isSynced = useInterviewContextSelector((s) => s.isSynced);
      return React.createElement("span", null, isSynced ? "Synced" : "Editing");
    }

    function NotesEditorMock() {
      renders.NotesEditor += 1;
      const notes = useInterviewContextSelector((s) => s.interviewNotes);
      setInterviewNotes = useInterviewContextSelector(
        (s) => s.setInterviewNotes,
      );
      return React.createElement(
        "div",
        { "data-testid": "notes-editor" },
        notes,
      );
    }

    await act(async () => {
      root!.render(
        React.createElement(
          InterviewContextProvider,
          null,
          React.createElement(MainPageMock),
          React.createElement(TitleBarMock),
          React.createElement(AskChatProviderMock),
          React.createElement(ResumePanelMock),
          React.createElement(ActiveProfilePanelMock),
          React.createElement(QuestionAssistantMock),
          React.createElement(SyncBadgeMock),
          React.createElement(NotesEditorMock),
        ),
      );
      await flushMicrotasks();
    });

    const before = { ...renders };
    const keystrokes = 25;
    for (let i = 1; i <= keystrokes; i++) {
      await act(async () => {
        setInterviewNotes(`Existing notes + char ${i}`);
      });
    }

    const deltas = Object.fromEntries(
      Object.keys(renders).map((k) => [
        k,
        renders[k as keyof typeof renders] - before[k as keyof typeof renders],
      ]),
    );

    assert.equal(
      deltas.MainPage,
      0,
      "MainPage must not re-render on notes edits",
    );
    assert.equal(
      deltas.TitleBar,
      0,
      "TitleBar must not re-render on notes edits",
    );
    assert.equal(
      deltas.AskChatProvider,
      0,
      "AskChatProvider must not re-render on notes edits",
    );
    assert.equal(
      deltas.ResumePanel,
      0,
      "ResumePanel must not re-render on notes edits",
    );
    assert.equal(
      deltas.ActiveProfilePanel,
      0,
      "ActiveProfilePanel must not re-render on notes edits",
    );
    assert.equal(
      deltas.QuestionAssistant,
      0,
      "QuestionAssistant must not re-render when hasNotes stays true",
    );
    assert.equal(
      deltas.SyncBadge,
      1,
      "SyncBadge should re-render once when isSynced flips true -> false",
    );
    assert.equal(
      deltas.NotesEditor,
      keystrokes,
      "NotesEditor should re-render once per keystroke",
    );

    // On-demand store read always reflects the latest draft without subscribing.
    const askSnapshot = readAskContext();
    assert.equal(
      askSnapshot.interviewNotes,
      `Existing notes + char ${keystrokes}`,
    );
    assert.equal(askSnapshot.resumeText?.length, fiftyKbResume.length);
  });

  it("benchmark (50 KB resume): selector store records lower commit time and far fewer consumer renders than single-context JSON.stringify baseline", async () => {
    const fiftyKbResume = "X".repeat(50 * 1024);
    const keystrokes = 60;

    // --- 1. Baseline: single React.Context + per-keystroke JSON.stringify ---
    interface BaselineCtx {
      interviewNotes: string;
      resumeText: string;
      jobDescription: string;
      isSynced: boolean;
      saveContext: () => void;
      setInterviewNotes: (v: string) => void;
    }
    const BaselineContext = React.createContext<BaselineCtx | null>(null);
    let baselineSetNotes!: (v: string) => void;
    let baselineRenders = 0;
    let baselineStringifyCount = 0;

    function BaselineProvider({ children }: { children: React.ReactNode }) {
      const [notes, setNotes] = React.useState("Initial");
      const [resume] = React.useState(fiftyKbResume);
      const [jd] = React.useState("Initial JD");
      const lastSaved = React.useRef(
        JSON.stringify({ notes: "Initial", resume, jd }),
      );
      const currentSnapshot = React.useMemo(() => {
        baselineStringifyCount += 1;
        return JSON.stringify({ notes: notes.trim(), resume, jd: jd.trim() });
      }, [notes, resume, jd]);
      const isSynced = currentSnapshot === lastSaved.current;
      const saveContext = React.useCallback(() => {
        void currentSnapshot;
      }, [currentSnapshot]);
      baselineSetNotes = setNotes;
      const value = React.useMemo(
        () => ({
          interviewNotes: notes,
          resumeText: resume,
          jobDescription: jd,
          isSynced,
          saveContext,
          setInterviewNotes: setNotes,
        }),
        [notes, resume, jd, isSynced, saveContext],
      );
      return React.createElement(BaselineContext.Provider, { value }, children);
    }

    function BaselineConsumer({ label }: { label: string }) {
      baselineRenders += 1;
      const ctx = React.useContext(BaselineContext)!;
      return React.createElement(
        "div",
        { "data-label": label },
        ctx.isSynced ? "1" : "0",
      );
    }

    const baselineContainer = new MiniElement("div", miniDoc);
    const baselineRoot = createRoot(baselineContainer as unknown as Element);
    await act(async () => {
      baselineRoot.render(
        React.createElement(
          BaselineProvider,
          null,
          React.createElement(BaselineConsumer, { label: "MainPage" }),
          React.createElement(BaselineConsumer, { label: "TitleBar" }),
          React.createElement(BaselineConsumer, { label: "AskChatProvider" }),
          React.createElement(BaselineConsumer, { label: "QuestionAssistant" }),
          React.createElement(BaselineConsumer, { label: "Copilot" }),
          React.createElement(BaselineConsumer, { label: "CompactCopilot" }),
          React.createElement(BaselineConsumer, { label: "SessionDetailPane" }),
          React.createElement(BaselineConsumer, { label: "NotesEditor" }),
        ),
      );
    });

    const baselineRendersBefore = baselineRenders;
    const baselineStringifyBefore = baselineStringifyCount;
    const baselineStart = performance.now();
    for (let i = 1; i <= keystrokes; i++) {
      await act(async () => {
        baselineSetNotes(`Initial keystroke ${i}`);
      });
    }
    const baselineMs = performance.now() - baselineStart;
    const baselineDeltaRenders = baselineRenders - baselineRendersBefore;
    const baselineDeltaStringify =
      baselineStringifyCount - baselineStringifyBefore;

    await act(async () => {
      baselineRoot.unmount();
    });

    // --- 2. Selector Store: InterviewContextProvider with narrow selectors ---
    fetchImpl = async () =>
      makeProfilesListResponse([
        makeProfile({
          id: "prof-bench",
          interviewNotes: "Initial",
          jobDescription: "Initial JD",
          resumeText: fiftyKbResume,
          resumeFileName: "resume-50kb.pdf",
        }),
      ]);

    let storeSetNotes!: (v: string) => void;
    let selectorRenders = 0;

    function SelectorSaveOnly() {
      selectorRenders += 1;
      useInterviewContextSelector((s) => s.saveContext);
      return null;
    }
    function SelectorStoreReadOnly() {
      selectorRenders += 1;
      useInterviewContextStore();
      return null;
    }
    function SelectorQuestionAssistant() {
      selectorRenders += 1;
      useInterviewContextSelector((s) => Boolean(s.interviewNotes.trim()));
      useInterviewContextSelector((s) => Boolean(s.resumeText?.trim()));
      useInterviewContextSelector((s) => Boolean(s.jobDescription.trim()));
      return null;
    }
    function SelectorCopilot() {
      selectorRenders += 1;
      useInterviewContextStore();
      useInterviewContextSelector((s) => s.isLoading);
      useInterviewContextSelector((s) => s.error);
      return null;
    }
    function SelectorCompactCopilot() {
      selectorRenders += 1;
      useInterviewContextStore();
      useInterviewContextSelector((s) => s.profileName);
      return null;
    }
    function SelectorNotesEditor() {
      selectorRenders += 1;
      const notes = useInterviewContextSelector((s) => s.interviewNotes);
      storeSetNotes = useInterviewContextSelector((s) => s.setInterviewNotes);
      return React.createElement("div", null, notes);
    }

    await act(async () => {
      root!.render(
        React.createElement(
          InterviewContextProvider,
          null,
          React.createElement(SelectorSaveOnly), // MainPage
          React.createElement(SelectorSaveOnly), // TitleBar
          React.createElement(SelectorStoreReadOnly), // AskChatProvider
          React.createElement(SelectorQuestionAssistant), // QuestionAssistant
          React.createElement(SelectorCopilot), // Copilot
          React.createElement(SelectorCompactCopilot), // CompactCopilot
          React.createElement(SelectorStoreReadOnly), // SessionDetailPane
          React.createElement(SelectorNotesEditor), // NotesEditor
        ),
      );
      await flushMicrotasks();
    });

    const selectorRendersBefore = selectorRenders;
    const selectorStart = performance.now();
    for (let i = 1; i <= keystrokes; i++) {
      await act(async () => {
        storeSetNotes(`Initial keystroke ${i}`);
      });
    }
    const selectorMs = performance.now() - selectorStart;
    const selectorDeltaRenders = selectorRenders - selectorRendersBefore;

    assert.equal(baselineDeltaRenders, keystrokes * 8);
    assert.equal(baselineDeltaStringify, keystrokes);
    assert.equal(
      selectorDeltaRenders,
      keystrokes,
      "only the active notes editor should re-render on each keystroke",
    );
    assert.ok(
      selectorDeltaRenders < baselineDeltaRenders,
      `expected selector renders (${selectorDeltaRenders}) < baseline (${baselineDeltaRenders})`,
    );
    assert.ok(
      selectorMs < baselineMs,
      `expected selector store commit time (${selectorMs.toFixed(2)}ms) < baseline (${baselineMs.toFixed(2)}ms)`,
    );
  });

  it("renders InterviewContextEditor profile Select with focus-visible ring and compact overlayInput", async () => {
    fetchImpl = async () =>
      makeProfilesListResponse([
        makeProfile({ id: "p-1", name: "Stripe Backend", stage: "Onsite" }),
      ]);

    const findSelect = (node: MiniElement): MiniElement | null => {
      if (
        node.tagName === "SELECT" &&
        node.attributes.get("aria-label") === "Active interview profile"
      ) {
        return node;
      }
      for (const child of node.childNodes) {
        const found = findSelect(child);
        if (found) return found;
      }
      return null;
    };

    for (const variant of ["drawer", "compact"] as const) {
      await act(async () => {
        root!.render(
          React.createElement(
            InterviewContextProvider,
            null,
            React.createElement(InterviewContextEditor, { variant }),
          ),
        );
        await flushMicrotasks();
      });

      const selectEl = findSelect(container!);
      assert.ok(selectEl, `expected profile select in ${variant} variant`);
      const cls = selectEl.attributes.get("class") ?? "";
      assert.ok(cls.includes("focus-visible:outline-none"));
      assert.ok(cls.includes("focus-visible:ring-2"));
      assert.ok(cls.includes("focus-visible:ring-ring"));
      assert.ok(cls.includes("focus-visible:ring-offset-1"));
      assert.ok(cls.includes("focus-visible:ring-offset-surface-base"));
      assert.ok(!cls.includes("focus:border-accent/60"));
      assert.ok(!/(^|\s)focus:outline-none(\s|$)/.test(cls));

      if (variant === "compact") {
        for (const token of overlayInput.split(/\s+/)) {
          assert.ok(
            cls.includes(token),
            `compact variant should preserve overlayInput token ${token}`,
          );
        }
      }
    }
  });

  it("syncs supporting document edits through saveContext, sessionStorage drafts, and duplicateProfile", async () => {
    let savedPatchBody: Record<string, unknown> | null = null;
    let createdPostBody: Record<string, unknown> | null = null;

    fetchImpl = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (method === "GET" && url.includes("/api/interview-profiles")) {
        return makeProfilesListResponse([
          makeProfile({
            id: "prof-1",
            name: "Stripe · Staff Backend",
            supportingDocs: [],
          }),
        ]);
      }
      if (
        method === "PATCH" &&
        url.includes("/api/interview-profiles/prof-1")
      ) {
        savedPatchBody = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        return makeProfileMutationResponse(
          makeProfile({
            id: "prof-1",
            name: "Stripe · Staff Backend",
            supportingDocs:
              savedPatchBody.supportingDocs as InterviewProfile["supportingDocs"],
          }),
        );
      }
      if (method === "POST" && url.endsWith("/api/interview-profiles")) {
        createdPostBody = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        return makeProfileMutationResponse(
          makeProfile({
            id: "prof-2",
            name: String(createdPostBody.name ?? "Copy"),
            supportingDocs:
              createdPostBody.supportingDocs as InterviewProfile["supportingDocs"],
          }),
          201,
        );
      }
      return makeProfilesListResponse([]);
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

    let addedId = "";
    await act(async () => {
      const added = latest.addSupportingDoc({
        title: "STAR Leadership Stories",
        fileName: "STAR_Leadership_Stories.md",
        category: "STAR Stories",
        content: "Led payments reliability rollout.",
        enabled: true,
      });
      assert.ok(added);
      addedId = added.id;
    });

    assert.equal(latest.supportingDocs.length, 1);
    assert.equal(latest.supportingDocs[0].enabled, true);

    // Toggle off and update category
    await act(async () => {
      latest.toggleSupportingDoc(addedId);
      latest.updateSupportingDoc(addedId, {
        category: "Playbook",
        title: "Payments Playbook",
      });
    });

    assert.equal(latest.supportingDocs[0].enabled, false);
    assert.equal(latest.supportingDocs[0].category, "Playbook");
    assert.equal(latest.supportingDocs[0].title, "Payments Playbook");

    // Flush to sessionStorage draft
    dispatchWindowEvent("pagehide");
    const draftRaw = sessionStore.getItem(APP_SESSION_KEYS.interviewDraft);
    assert.ok(draftRaw);
    const parsedDraft = JSON.parse(draftRaw) as {
      supportingDocs?: Array<{
        title: string;
        category: string;
        enabled: boolean;
      }>;
    };
    assert.equal(parsedDraft.supportingDocs?.length, 1);
    assert.equal(parsedDraft.supportingDocs?.[0].title, "Payments Playbook");
    assert.equal(parsedDraft.supportingDocs?.[0].enabled, false);

    // Save to server sends supportingDocs in PATCH body
    await act(async () => {
      const ok = await latest.saveContext();
      assert.equal(ok, true);
    });
    assert.ok(savedPatchBody);
    const savedDocs = (savedPatchBody as { supportingDocs?: unknown[] })
      .supportingDocs;
    assert.equal(savedDocs?.length, 1);

    // Duplicate profile clones supportingDocs with fresh IDs
    await act(async () => {
      const duplicated = await latest.duplicateProfile("prof-1");
      assert.ok(duplicated);
    });
    assert.ok(createdPostBody);
    const copiedDocs = (
      createdPostBody as {
        supportingDocs?: Array<{ id: string; title: string }>;
      }
    ).supportingDocs;
    assert.equal(copiedDocs?.length, 1);
    assert.equal(copiedDocs?.[0].title, "Payments Playbook");
    assert.notEqual(copiedDocs?.[0].id, addedId);

    // Removing a supporting doc updates state
    await act(async () => {
      latest.removeSupportingDoc(latest.supportingDocs[0].id);
    });
    assert.equal(latest.supportingDocs.length, 0);
  });
});
