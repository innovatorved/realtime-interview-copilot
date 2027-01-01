import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  buildSessionMeta,
  type ArchivedSessionSnapshot,
} from "@/lib/interview-memory";
import type { PaginationInfo, SavedNote } from "@/lib/types";

let History: typeof import("@/components/History").default;
let SessionDetailPane: typeof import("@/components/history/SessionDetailPane").SessionDetailPane;
let InterviewContextProvider: typeof import("@/components/InterviewContextProvider").InterviewContextProvider;
let LiveAnnouncerProvider: typeof import("@/components/ui/LiveAnnouncer").LiveAnnouncerProvider;

const GLOBAL_KEYS = [
  "window",
  "document",
  "location",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Document",
  "EventTarget",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "FocusEvent",
  "CustomEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "NodeFilter",
] as const;

let domWindow: Window;
let domDoc: Document;
let savedGlobals: Map<string, PropertyDescriptor | undefined>;
let root: Root | null = null;
let container: HTMLDivElement;

function applyGlobals(win: Window) {
  const assign = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  };
  assign("window", win);
  assign("document", win.document);
  assign("location", win.location);
  assign("navigator", win.navigator);
  assign("HTMLElement", win.HTMLElement);
  assign("Element", win.Element);
  assign("Node", win.Node);
  assign("Document", win.Document);
  assign("EventTarget", win.EventTarget);
  assign("Event", win.Event);
  assign("KeyboardEvent", win.KeyboardEvent);
  assign("MouseEvent", win.MouseEvent);
  assign("PointerEvent", win.PointerEvent ?? win.MouseEvent);
  assign("FocusEvent", win.FocusEvent);
  assign("CustomEvent", win.CustomEvent);
  assign("MutationObserver", win.MutationObserver);
  assign(
    "ResizeObserver",
    win.ResizeObserver ??
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
  );
  assign("getComputedStyle", win.getComputedStyle.bind(win));
  assign("requestAnimationFrame", win.requestAnimationFrame.bind(win));
  assign("cancelAnimationFrame", win.cancelAnimationFrame.bind(win));
  assign("localStorage", win.localStorage);
  assign("sessionStorage", win.sessionStorage);
  assign("NodeFilter", win.NodeFilter);
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
}

function makeSession(
  overrides: Partial<ArchivedSessionSnapshot> = {},
): ArchivedSessionSnapshot {
  return {
    id: "sess-1",
    title: "Senior Backend Systems Interview",
    archivedAt: Date.UTC(2026, 3, 15, 14, 30, 0),
    reason: "new-session",
    segments: [
      {
        id: "seg-1",
        text: "Walk me through a multi-region ledger.",
        startTime: 14,
        endTime: 25,
        speaker: 0,
        speakerRole: "interviewer",
        words: [],
        isFinal: true,
        timestamp: "2026-04-15T14:00:14.000Z",
      },
    ],
    turns: [
      {
        id: "turn-1",
        question: "How do you prevent duplicate writes?",
        answer: "Use idempotency keys replicated in quorum.",
        createdAt: Date.UTC(2026, 3, 15, 14, 15, 0),
        kind: "copilot",
      },
    ],
    askMessages: [
      {
        id: "ask-1",
        role: "user",
        text: "Explain Raft leader election briefly.",
        ts: Date.UTC(2026, 3, 15, 14, 20, 0),
      },
    ],
    completion: "",
    debrief: {
      keyMoments: ["Framed WAL trade-offs clearly."],
      strengths: ["Strong distributed systems intuition."],
      gaps: ["Mention storage retention cost."],
      followUpItems: [{ text: "Send diagram", checked: false }],
      generatedAt: Date.UTC(2026, 3, 15, 14, 35, 0),
    },
    ...overrides,
  };
}

const emptyPagination: PaginationInfo = {
  page: 1,
  limit: 8,
  total: 0,
  totalPages: 1,
};

function findButtonByText(
  rootEl: ParentNode,
  text: string,
): HTMLButtonElement | undefined {
  return Array.from(rootEl.querySelectorAll("button")).find(
    (btn) => btn.textContent?.trim() === text,
  ) as HTMLButtonElement | undefined;
}

describe("SessionDetailPane & History archived session export", () => {
  before(async () => {
    savedGlobals = new Map(
      GLOBAL_KEYS.map((k) => [
        k,
        Object.getOwnPropertyDescriptor(globalThis, k),
      ]),
    );
    domWindow = new Window({ url: "http://localhost/" });
    domDoc = domWindow.document as unknown as Document;
    applyGlobals(domWindow);

    ({ default: History } = await import("@/components/History"));
    ({ SessionDetailPane } = await import(
      "@/components/history/SessionDetailPane"
    ));
    ({ InterviewContextProvider } = await import(
      "@/components/InterviewContextProvider"
    ));
    ({ LiveAnnouncerProvider } = await import("@/components/ui/LiveAnnouncer"));
  });

  beforeEach(() => {
    applyGlobals(domWindow);
    container = domDoc.createElement("div");
    domDoc.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
  });

  after(async () => {
    await domWindow.close();
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT;
  });

  it("renders Export .md, Export PDF, and Copy Session in SessionDetailPane and copies full session artifact", async () => {
    const session = makeSession();
    const exportedCalls: Array<{
      format: "markdown" | "pdf";
      id: string;
    }> = [];
    const copiedTexts: string[] = [];

    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedTexts.push(text);
        },
      },
    });

    await act(async () => {
      root?.render(
        <InterviewContextProvider>
          <SessionDetailPane
            session={session}
            formatRelativeTime={() => "2h ago"}
            onResumeSession={() => {}}
            onUpdateDebrief={() => {}}
            onRequestDelete={() => {}}
            onExportSession={(format, s) =>
              exportedCalls.push({ format, id: s.id })
            }
          />
        </InterviewContextProvider>,
      );
    });

    const mdBtn = findButtonByText(container, "Export .md");
    const pdfBtn = findButtonByText(container, "Export PDF");
    const copyBtn = findButtonByText(container, "Copy Session");

    assert.ok(mdBtn, "Expected Export .md button in session header");
    assert.ok(pdfBtn, "Expected Export PDF button in session header");
    assert.ok(copyBtn, "Expected Copy Session button in session header");
    assert.equal(findButtonByText(container, "Copy Transcript"), undefined);

    await act(async () => {
      mdBtn.click();
      pdfBtn.click();
    });

    assert.deepEqual(exportedCalls, [
      { format: "markdown", id: "sess-1" },
      { format: "pdf", id: "sess-1" },
    ]);

    await act(async () => {
      copyBtn.click();
    });

    assert.equal(copiedTexts.length, 1);
    const copied = copiedTexts[0];
    assert.match(copied, /# Senior Backend Systems Interview/);
    assert.match(copied, /## Interview Debrief/);
    assert.match(copied, /Framed WAL trade-offs clearly\./);
    assert.match(copied, /## Copilot Q&A Turns/);
    assert.match(copied, /How do you prevent duplicate writes\?/);
    assert.match(copied, /## Ask AI Thread/);
    assert.match(copied, /Explain Raft leader election briefly\./);
    assert.match(copied, /## Transcript/);
    assert.match(copied, /Walk me through a multi-region ledger\./);
  });

  it("enables History footer Export .md and Export PDF when cloud notes are empty and exports archived sessions", async () => {
    const s1 = makeSession({ id: "sess-1", title: "First Interview" });
    const s2 = makeSession({ id: "sess-2", title: "Second Interview" });
    const noteExportCalls: Array<{
      format: "markdown" | "pdf";
      noteIds?: string[];
    }> = [];
    const sessionExportCalls: Array<{
      format: "markdown" | "pdf";
      ids: string[];
    }> = [];

    await act(async () => {
      root?.render(
        <LiveAnnouncerProvider>
          <InterviewContextProvider>
            <History
              notes={[]}
              archivedSessions={[buildSessionMeta(s1), buildSessionMeta(s2)]}
              archivedSessionDetails={{ [s1.id]: s1, [s2.id]: s2 }}
              pagination={emptyPagination}
              isLoading={false}
              onPageChange={() => {}}
              onSearch={() => {}}
              onDelete={() => {}}
              onExport={(format, noteIds) =>
                noteExportCalls.push({ format, noteIds })
              }
              onExportSessions={(format, sessions) =>
                sessionExportCalls.push({
                  format,
                  ids: sessions.map((s) => s.id),
                })
              }
              isExporting={false}
            />
          </InterviewContextProvider>
        </LiveAnnouncerProvider>,
      );
    });

    const sidebar = container.querySelector(
      'aside, [aria-label="Saved notes list"]',
    );
    assert.ok(sidebar, "Expected primary notes sidebar");

    const footerMd = findButtonByText(sidebar, "Export .md");
    const footerPdf = findButtonByText(sidebar, "Export PDF");
    assert.ok(footerMd, "Expected footer Export .md button");
    assert.ok(footerPdf, "Expected footer Export PDF button");
    assert.equal(footerMd.disabled, false);
    assert.equal(footerPdf.disabled, false);
    assert.match(footerMd.title, /2 archived sessions as Markdown/);
    assert.match(footerPdf.title, /2 archived sessions as PDF/);

    await act(async () => {
      footerMd.click();
      footerPdf.click();
    });

    assert.equal(noteExportCalls.length, 0);
    assert.deepEqual(sessionExportCalls, [
      { format: "markdown", ids: ["sess-1", "sess-2"] },
      { format: "pdf", ids: ["sess-1", "sess-2"] },
    ]);
  });

  it("keeps cloud note export intact when notes exist, and switches to archived sessions on the Sessions tab", async () => {
    const s1 = makeSession({ id: "sess-1", title: "Archived Round" });
    const note: SavedNote = {
      id: "note-1",
      userId: "user-1",
      tag: "Copilot",
      content: "Cloud saved note content",
      createdAt: "2026-04-15T14:00:00.000Z",
    };

    const noteExportCalls: Array<"markdown" | "pdf"> = [];
    const sessionExportCalls: Array<{
      format: "markdown" | "pdf";
      ids: string[];
    }> = [];

    await act(async () => {
      root?.render(
        <LiveAnnouncerProvider>
          <InterviewContextProvider>
            <History
              notes={[note]}
              archivedSessions={[buildSessionMeta(s1)]}
              archivedSessionDetails={{ [s1.id]: s1 }}
              pagination={{ page: 1, limit: 8, total: 1, totalPages: 1 }}
              isLoading={false}
              onPageChange={() => {}}
              onSearch={() => {}}
              onDelete={() => {}}
              onExport={(format) => noteExportCalls.push(format)}
              onExportSessions={(format, sessions) =>
                sessionExportCalls.push({
                  format,
                  ids: sessions.map((s) => s.id),
                })
              }
              isExporting={false}
            />
          </InterviewContextProvider>
        </LiveAnnouncerProvider>,
      );
    });

    const sidebar = container.querySelector(
      'aside, [aria-label="Saved notes list"]',
    );
    assert.ok(sidebar);

    const footerMd = findButtonByText(sidebar, "Export .md");
    assert.ok(footerMd);
    assert.match(footerMd.title, /cloud notes/i);

    await act(async () => {
      footerMd.click();
    });
    assert.deepEqual(noteExportCalls, ["markdown"]);
    assert.equal(sessionExportCalls.length, 0);

    // Switch to the Sessions filter pill
    const sessionsTab = findButtonByText(sidebar, "Sessions");
    assert.ok(sessionsTab);
    await act(async () => {
      sessionsTab.click();
    });

    const sessionsFooterPdf = findButtonByText(sidebar, "Export PDF");
    assert.ok(sessionsFooterPdf);
    assert.equal(sessionsFooterPdf.disabled, false);
    assert.match(sessionsFooterPdf.title, /1 archived session as PDF/);

    await act(async () => {
      sessionsFooterPdf.click();
    });
    assert.deepEqual(sessionExportCalls, [{ format: "pdf", ids: ["sess-1"] }]);
  });
});
