import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Window } from "happy-dom";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveAnnouncerProvider } from "@/components/ui/LiveAnnouncer";
import type { ArchivedSessionMeta } from "@/lib/interview-memory";
import type { SavedNote } from "@/lib/types";

const { mock } = (await import("bun:test" as string)) as {
  mock: {
    module: (specifier: string, factory: () => Record<string, unknown>) => void;
  };
};

mock.module("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({ data: null }),
  },
  getStoredSessionToken: () => null,
  clearStoredSessionToken: () => {},
  asAppSessionUser: (user: unknown) =>
    user && typeof user === "object" ? user : undefined,
  isApprovedSessionUser: (user: unknown) => {
    if (!user || typeof user !== "object") return false;
    const u = user as { id?: string; isApproved?: boolean; isBanned?: boolean };
    return Boolean(u.id && !u.isBanned && u.isApproved === true);
  },
}));

let modulesLoaded = false;
let InterviewContextProvider: typeof import("@/components/InterviewContextProvider").InterviewContextProvider;
let History: typeof import("@/components/History").default;

async function ensureModulesLoaded() {
  if (modulesLoaded) return;
  modulesLoaded = true;
  const hadWindow = "window" in globalThis && globalThis.window !== undefined;
  const hadDocument =
    "document" in globalThis && globalThis.document !== undefined;
  let tempWin: Window | null = null;
  if (!hadWindow || !hadDocument) {
    tempWin = new Window();
    if (!hadWindow) {
      (globalThis as Record<string, unknown>).window = tempWin;
    }
    if (!hadDocument) {
      (globalThis as Record<string, unknown>).document = tempWin.document;
    }
  }
  try {
    ({ InterviewContextProvider } = await import(
      "@/components/InterviewContextProvider"
    ));
    ({ default: History } = await import("@/components/History"));
  } finally {
    if (tempWin) {
      if (!hadWindow) {
        (globalThis as Record<string, unknown>).window = undefined;
      }
      if (!hadDocument) {
        (globalThis as Record<string, unknown>).document = undefined;
      }
      tempWin.happyDOM.close();
    }
  }
}

const sampleNotes: SavedNote[] = [
  {
    id: "note-1",
    userId: "user-1",
    tag: "Copilot",
    content: "# System Design Notes\nDiscuss sharding and replication.",
    createdAt: "2026-06-01T10:00:00.000Z",
  },
  {
    id: "note-2",
    userId: "user-1",
    tag: "Ask AI",
    content: "Send portfolio links to hiring manager",
    createdAt: "2026-06-02T11:00:00.000Z",
  },
];

const sampleSessions: ArchivedSessionMeta[] = [
  {
    id: "session-1",
    title: "Stripe Staff Backend Round",
    archivedAt: Date.parse("2026-06-03T12:00:00.000Z"),
    reason: "new-session",
    segmentCount: 0,
    turnCount: 0,
    askMessageCount: 0,
    hasDebrief: false,
    durationMs: 0,
    searchSnippet: "",
  },
];

describe("History accessibility semantics", () => {
  it("sets aria-pressed on All and tag filter buttons", async () => {
    await ensureModulesLoaded();
    const html = renderToStaticMarkup(
      <InterviewContextProvider>
        <LiveAnnouncerProvider>
          <History
            notes={sampleNotes}
            archivedSessions={sampleSessions}
            pagination={{ page: 1, limit: 20, total: 2, totalPages: 1 }}
            isLoading={false}
            onPageChange={() => {}}
            onSearch={() => {}}
            onDelete={() => {}}
            onExport={() => {}}
            isExporting={false}
          />
        </LiveAnnouncerProvider>
      </InterviewContextProvider>,
    );

    assert.match(
      html,
      /<button[^>]*aria-pressed="true"[^>]*>All<\/button>/,
      "All filter button should have aria-pressed='true' initially",
    );
    assert.match(
      html,
      /<button[^>]*aria-pressed="false"[^>]*>Sessions<\/button>/,
      "Inactive tag filter buttons should have aria-pressed='false'",
    );
    assert.match(
      html,
      /<button[^>]*aria-pressed="false"[^>]*>Copilot<\/button>/,
    );
    assert.match(
      html,
      /<button[^>]*aria-pressed="false"[^>]*>Summarizer<\/button>/,
    );
    assert.match(
      html,
      /<button[^>]*aria-pressed="false"[^>]*>Ask AI<\/button>/,
    );
  });

  it("sets aria-current='true' on the active note button and omits it on inactive notes", async () => {
    await ensureModulesLoaded();
    const html = renderToStaticMarkup(
      <InterviewContextProvider>
        <LiveAnnouncerProvider>
          <History
            notes={sampleNotes}
            archivedSessions={[]}
            pagination={{ page: 1, limit: 20, total: 2, totalPages: 1 }}
            isLoading={false}
            onPageChange={() => {}}
            onSearch={() => {}}
            onDelete={() => {}}
            onExport={() => {}}
            isExporting={false}
          />
        </LiveAnnouncerProvider>
      </InterviewContextProvider>,
    );

    const currentMatches = html.match(/aria-current="true"/g) ?? [];
    assert.equal(
      currentMatches.length,
      1,
      "Exactly one active note button should carry aria-current='true'",
    );
    assert.match(
      html,
      /<button[^>]*aria-current="true"[^>]*>[\s\S]*?System Design Notes[\s\S]*?<\/button>/,
    );
  });

  it("sets aria-current='true' on the active archived session button when sessions are active", async () => {
    await ensureModulesLoaded();
    const html = renderToStaticMarkup(
      <InterviewContextProvider>
        <LiveAnnouncerProvider>
          <History
            notes={[]}
            archivedSessions={sampleSessions}
            pagination={{ page: 1, limit: 20, total: 0, totalPages: 1 }}
            isLoading={false}
            onPageChange={() => {}}
            onSearch={() => {}}
            onDelete={() => {}}
            onExport={() => {}}
            isExporting={false}
          />
        </LiveAnnouncerProvider>
      </InterviewContextProvider>,
    );

    assert.match(
      html,
      /<button[^>]*aria-current="true"[^>]*>[\s\S]*?Stripe Staff Backend Round[\s\S]*?<\/button>/,
    );
  });

  it("gives each export checkbox a unique aria-label containing firstLine", async () => {
    await ensureModulesLoaded();
    const html = renderToStaticMarkup(
      <InterviewContextProvider>
        <LiveAnnouncerProvider>
          <History
            notes={sampleNotes}
            archivedSessions={[]}
            pagination={{ page: 1, limit: 20, total: 2, totalPages: 1 }}
            isLoading={false}
            onPageChange={() => {}}
            onSearch={() => {}}
            onDelete={() => {}}
            onExport={() => {}}
            isExporting={false}
          />
        </LiveAnnouncerProvider>
      </InterviewContextProvider>,
    );

    assert.match(
      html,
      /<input[^>]*type="checkbox"[^>]*aria-label="Select note for export: System Design Notes"/,
    );
    assert.match(
      html,
      /<input[^>]*type="checkbox"[^>]*aria-label="Select note for export: Send portfolio links to hiring manager"/,
    );
    assert.doesNotMatch(
      html,
      /aria-label="Select note for export"/,
      "Export checkboxes must not share the generic duplicate aria-label",
    );
  });
});
