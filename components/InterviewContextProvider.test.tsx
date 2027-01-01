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

const { InterviewContextProvider, useInterviewContext } = await import(
  "@/components/InterviewContextProvider"
);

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

  it("reconciles PATCH saves cleanly and preserves newer in-flight local edits", async () => {
    let serverProfile = makeProfile({
      id: "prof-1",
      name: "Initial Profile",
      company: "Acme",
      stage: "Onsite",
      interviewNotes: "Initial notes",
    });

    let resolvePatch: ((res: Response) => void) | null = null;
    let patchCount = 0;

    fetchImpl = async (_input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET") {
        return makeProfilesListResponse([serverProfile], serverProfile.id);
      }
      if (method === "PATCH") {
        patchCount++;
        const body = JSON.parse(
          String(init?.body ?? "{}"),
        ) as Partial<InterviewProfile>;
        const updated = makeProfile({
          ...serverProfile,
          ...body,
          id: serverProfile.id,
        });
        serverProfile = updated;
        if (patchCount === 2) {
          return new Promise<Response>((resolve) => {
            resolvePatch = resolve;
          });
        }
        return makeProfileMutationResponse(updated);
      }
      return makeProfilesListResponse([serverProfile], serverProfile.id);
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

    assert.equal(latest.isSynced, true);

    // First PATCH: local draft matches saved response -> dirty flag clears.
    await act(async () => {
      latest.setInterviewNotes("Saved via PATCH");
    });
    assert.equal(latest.isSynced, false);

    let ok = false;
    await act(async () => {
      ok = await latest.saveContext();
      await flushMicrotasks();
    });
    assert.equal(ok, true);
    assert.equal(latest.isSynced, true);

    // Because dirty flag was cleared, a subsequent fetchContext applies server updates.
    serverProfile = makeProfile({
      ...serverProfile,
      interviewNotes: "Server updated remotely",
    });
    await act(async () => {
      await latest.fetchContext();
      await flushMicrotasks();
    });
    assert.equal(latest.interviewNotes, "Server updated remotely");
    assert.equal(latest.isSynced, true);

    // Second PATCH: user edits while PATCH is in flight -> dirty flag stays set.
    await act(async () => {
      latest.setInterviewNotes("First in-flight edit");
    });

    let savePromise!: Promise<boolean>;
    await act(async () => {
      savePromise = latest.saveContext();
      await flushMicrotasks();
    });
    assert.ok(resolvePatch, "expected second PATCH to be pending");

    await act(async () => {
      latest.setInterviewNotes("Newer local edit during PATCH");
    });

    await act(async () => {
      resolvePatch!(makeProfileMutationResponse(serverProfile));
      ok = await savePromise;
      await flushMicrotasks();
    });

    assert.equal(ok, true);
    assert.equal(latest.isSynced, false);
    assert.equal(latest.interviewNotes, "Newer local edit during PATCH");

    // Subsequent fetchContext must not clobber the newer local edit.
    await act(async () => {
      await latest.fetchContext();
      await flushMicrotasks();
    });
    assert.equal(latest.interviewNotes, "Newer local edit during PATCH");
  });

  it("reconciles POST saves by backfilling activeProfileId and handling in-flight edits", async () => {
    let serverProfiles: InterviewProfile[] = [];
    let resolvePost: ((res: Response) => void) | null = null;
    let holdNextPost = false;

    fetchImpl = async (_input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET") {
        return makeProfilesListResponse(
          serverProfiles,
          serverProfiles[0]?.id ?? null,
        );
      }
      if (method === "POST") {
        const body = JSON.parse(
          String(init?.body ?? "{}"),
        ) as Partial<InterviewProfile>;
        const created = makeProfile({
          id: "prof-created-1",
          name: body.name ?? "Default Profile",
          company: body.company ?? null,
          stage: body.stage ?? null,
          interviewNotes: body.interviewNotes ?? null,
          resumeText: body.resumeText ?? null,
          resumeFileName: body.resumeFileName ?? null,
          jobDescription: body.jobDescription ?? null,
          isActive: true,
        });
        serverProfiles = [created];
        if (holdNextPost) {
          return new Promise<Response>((resolve) => {
            resolvePost = resolve;
          });
        }
        return makeProfileMutationResponse(created, 201);
      }
      return makeProfilesListResponse(serverProfiles);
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

    assert.equal(latest.activeProfileId, null);

    // Edit local fields and save via POST -> backfills activeProfileId & clears dirty flag.
    await act(async () => {
      latest.setCompany("Stripe");
      latest.setInterviewNotes("Initial POST notes");
    });

    let ok = false;
    await act(async () => {
      ok = await latest.saveContext();
      await flushMicrotasks();
    });

    assert.equal(ok, true);
    assert.equal(latest.activeProfileId, "prof-created-1");
    assert.equal(latest.isSynced, true);
    assert.equal(
      fetchCalls.filter((c) => c.method === "POST").length,
      1,
      "expected initial save to use POST",
    );

    // Dirty flag was cleared, so a subsequent fetchContext applies remote changes.
    serverProfiles = [
      makeProfile({
        ...serverProfiles[0],
        interviewNotes: "Remote change after POST",
      }),
    ];
    await act(async () => {
      await latest.fetchContext();
      await flushMicrotasks();
    });
    assert.equal(latest.interviewNotes, "Remote change after POST");

    // Reset to empty state via logout and test in-flight edit during POST.
    serverProfiles = [];
    holdNextPost = true;
    await act(async () => {
      notifyLogout();
      await flushMicrotasks();
    });
    await act(async () => {
      latest.setInterviewNotes("First POST edit");
    });

    let postPromise!: Promise<boolean>;
    await act(async () => {
      postPromise = latest.saveContext();
      await flushMicrotasks();
    });
    assert.ok(resolvePost, "expected held POST request");

    await act(async () => {
      latest.setInterviewNotes("Newer edit during POST");
    });

    await act(async () => {
      resolvePost!(makeProfileMutationResponse(serverProfiles[0], 201));
      ok = await postPromise;
      await flushMicrotasks();
    });

    assert.equal(ok, true);
    assert.equal(latest.activeProfileId, "prof-created-1");
    assert.equal(latest.isSynced, false);

    // Dirty flag remained true, so fetchContext preserves the newer edit.
    await act(async () => {
      await latest.fetchContext();
      await flushMicrotasks();
    });
    assert.equal(latest.interviewNotes, "Newer edit during POST");
  });

  it("resolves active profile fallbacks consistently on hydration and deletion", async () => {
    const p1 = makeProfile({
      id: "p-1",
      name: "First",
      isActive: false,
      interviewNotes: "Notes 1",
    });
    const p2 = makeProfile({
      id: "p-2",
      name: "Second (isActive)",
      isActive: true,
      interviewNotes: "Notes 2",
    });
    const p3 = makeProfile({
      id: "p-3",
      name: "Third",
      isActive: false,
      interviewNotes: "Notes 3",
    });

    let getResponse = makeProfilesListResponse([p1, p2, p3], "missing-id");
    let deleteResponse: Response | null = null;

    fetchImpl = async (_input, init) => {
      if ((init?.method ?? "GET") === "DELETE") {
        return deleteResponse!;
      }
      return getResponse;
    };

    let latest!: CtxValue;
    function Probe() {
      latest = useInterviewContext();
      return null;
    }

    // 1. Hydration with unmatched activeProfileId falls back to isActive profile (p2).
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

    assert.equal(latest.activeProfileId, "p-2");
    assert.equal(latest.activeProfile?.id, "p-2");
    assert.equal(latest.profileName, "Second (isActive)");

    // 2. Hydration with no matching activeProfileId and no isActive falls back to profiles[0] (p1).
    getResponse = makeProfilesListResponse(
      [
        { ...p1, isActive: false },
        { ...p3, isActive: false },
      ],
      null,
    );
    await act(async () => {
      await latest.fetchContext();
      await flushMicrotasks();
    });

    assert.equal(latest.activeProfileId, "p-1");
    assert.equal(latest.activeProfile?.id, "p-1");
    assert.equal(latest.profileName, "First");

    // 3. Deleting active profile with unmatched activeProfileId falls back to isActive -> first -> null.
    deleteResponse = new Response(
      JSON.stringify({
        ok: true,
        deletedId: "p-1",
        activeProfileId: "non-existent",
        profiles: [p3, p2],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

    let deleted = false;
    await act(async () => {
      deleted = await latest.deleteProfile("p-1");
      await flushMicrotasks();
    });

    assert.equal(deleted, true);
    assert.equal(latest.activeProfileId, "p-2");
    assert.equal(latest.activeProfile?.id, "p-2");

    // 4. Deleting active profile when no remaining profile has isActive falls back to first item (p3).
    deleteResponse = new Response(
      JSON.stringify({
        ok: true,
        deletedId: "p-2",
        activeProfileId: "",
        profiles: [{ ...p3, isActive: false }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

    await act(async () => {
      deleted = await latest.deleteProfile("p-2");
      await flushMicrotasks();
    });

    assert.equal(deleted, true);
    assert.equal(latest.activeProfileId, "p-3");
    assert.equal(latest.activeProfile?.id, "p-3");

    // 5. Deleting last active profile falls back to null and default profile name.
    deleteResponse = new Response(
      JSON.stringify({
        ok: true,
        deletedId: "p-3",
        activeProfileId: "",
        profiles: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

    await act(async () => {
      deleted = await latest.deleteProfile("p-3");
      await flushMicrotasks();
    });

    assert.equal(deleted, true);
    assert.equal(latest.activeProfileId, null);
    assert.equal(latest.activeProfile, null);
    assert.equal(latest.profileName, "Default Profile");
  });

  it("marks local draft dirty across all seven draft setters so fetchContext preserves edits", async () => {
    const serverProfile = makeProfile({
      id: "prof-1",
      name: "Server Name",
      company: "Server Co",
      stage: "Phone Screen",
      interviewNotes: "Server Notes",
      jobDescription: "Server JD",
      resumeText: "Server Resume",
      resumeFileName: "server.pdf",
    });

    fetchImpl = async () =>
      makeProfilesListResponse([serverProfile], serverProfile.id);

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

    assert.equal(latest.isSynced, true);

    const cases: Array<{
      label: string;
      mutate: () => void;
      verify: () => void;
    }> = [
      {
        label: "setProfileName",
        mutate: () => latest.setProfileName("Edited Name"),
        verify: () => assert.equal(latest.profileName, "Edited Name"),
      },
      {
        label: "setCompany",
        mutate: () => latest.setCompany("Edited Co"),
        verify: () => assert.equal(latest.company, "Edited Co"),
      },
      {
        label: "setStage",
        mutate: () => latest.setStage("Final Round"),
        verify: () => assert.equal(latest.stage, "Final Round"),
      },
      {
        label: "setInterviewNotes",
        mutate: () => latest.setInterviewNotes("Edited Notes"),
        verify: () => assert.equal(latest.interviewNotes, "Edited Notes"),
      },
      {
        label: "setJobDescription",
        mutate: () => latest.setJobDescription("Edited JD"),
        verify: () => assert.equal(latest.jobDescription, "Edited JD"),
      },
      {
        label: "setResumeParsed",
        mutate: () => latest.setResumeParsed("New Resume", "new.pdf"),
        verify: () => {
          assert.equal(latest.resumeText, "New Resume");
          assert.equal(latest.resumeFileName, "new.pdf");
        },
      },
      {
        label: "clearResume",
        mutate: () => latest.clearResume(),
        verify: () => {
          assert.equal(latest.resumeText, null);
          assert.equal(latest.resumeFileName, null);
        },
      },
    ];

    for (const tc of cases) {
      // Re-hydrate cleanly before each setter check by resetting via logout + fetchContext.
      await act(async () => {
        notifyLogout();
        await flushMicrotasks();
      });
      await act(async () => {
        await latest.fetchContext();
        await flushMicrotasks();
      });
      assert.equal(
        latest.isSynced,
        true,
        `precondition synced for ${tc.label}`,
      );

      await act(async () => {
        tc.mutate();
      });
      assert.equal(latest.isSynced, false, `expected dirty after ${tc.label}`);

      // A server refetch must preserve the dirty local draft instead of clobbering it.
      await act(async () => {
        await latest.fetchContext();
        await flushMicrotasks();
      });
      tc.verify();
      assert.equal(
        latest.isSynced,
        false,
        `expected unsynced after refetch for ${tc.label}`,
      );
    }
  });
});
