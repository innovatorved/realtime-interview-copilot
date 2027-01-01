import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import {
  buildPrintableSessionHtml,
  buildSessionExportFilename,
  exportArchivedSessions,
  formatArchivedSessionMarkdown,
  formatArchivedSessionsMarkdown,
  printHtmlInSandboxedIframe,
  sanitizeSessionFilename,
} from "@/lib/history/session-export";
import type { ArchivedSessionSnapshot } from "@/lib/interview-memory";

function makeSession(
  overrides: Partial<ArchivedSessionSnapshot> = {},
): ArchivedSessionSnapshot {
  return {
    id: "sess-1",
    title: "Senior Backend Systems Interview",
    archivedAt: Date.UTC(2026, 3, 15, 14, 30, 0),
    reason: "new-session",
    segments: [],
    turns: [],
    askMessages: [],
    completion: "",
    ...overrides,
  };
}

describe("session-export", () => {
  describe("formatArchivedSessionMarkdown", () => {
    it("formats full session with debrief, Q&A turns, Ask AI messages, and transcript", () => {
      const session = makeSession({
        debrief: {
          keyMoments: ["Explained WAL trade-offs for 50k TPS ledger."],
          strengths: ["Clear SLA framing before schema design."],
          gaps: ["Could quantify 90-day audit storage costs."],
          followUpItems: [
            { text: "Share architecture diagram", checked: true },
            { text: "Review clock skew mitigation", checked: false },
          ],
          generatedAt: Date.UTC(2026, 3, 15, 15, 0, 0),
        },
        turns: [
          {
            id: "t-1",
            question: "How do you handle regional failover?",
            answer: "Replicate the idempotency index synchronously in quorum.",
            createdAt: Date.UTC(2026, 3, 15, 14, 10, 0),
            kind: "copilot",
          },
          {
            id: "t-2",
            question: "Call Summary",
            answer: "Strong systems fundamentals with clear trade-offs.",
            createdAt: Date.UTC(2026, 3, 15, 14, 25, 0),
            kind: "summarizer",
          },
        ],
        askMessages: [
          {
            id: "a-1",
            role: "user",
            text: "What is TrueTime vs HLC?",
            ts: Date.UTC(2026, 3, 15, 14, 12, 0),
          },
          {
            id: "a-2",
            role: "assistant",
            text: "TrueTime uses GPS/atomic clocks; HLC combines physical and logical clocks.",
            ts: Date.UTC(2026, 3, 15, 14, 12, 5),
          },
        ],
        segments: [
          {
            id: "seg-1",
            text: "Let's design a multi-region payment ledger.",
            startTime: 14,
            endTime: 22,
            speaker: 0,
            speakerRole: "interviewer",
            words: [],
            isFinal: true,
            timestamp: "2026-04-15T14:00:14.000Z",
          },
          {
            id: "seg-2",
            text: "I'd separate the append-only WAL from read projections.",
            startTime: 38,
            endTime: 120,
            speaker: 1,
            speakerRole: "candidate",
            words: [],
            isFinal: true,
            timestamp: "2026-04-15T14:00:38.000Z",
          },
        ],
      });

      const md = formatArchivedSessionMarkdown(session);
      assert.match(md, /^# Senior Backend Systems Interview/m);
      assert.match(md, /Auto-archived on New Session/);
      assert.match(md, /2m transcript/);
      assert.match(md, /1 Q&A turn/);
      assert.match(md, /2 Ask AI messages/);
      assert.match(md, /## Interview Debrief/);
      assert.match(md, /### Key Moments/);
      assert.match(md, /- Explained WAL trade-offs for 50k TPS ledger\./);
      assert.match(md, /### Strengths/);
      assert.match(md, /### Gaps/);
      assert.match(md, /### Follow-Up Items/);
      assert.match(md, /- \[x\] Share architecture diagram/);
      assert.match(md, /- \[ \] Review clock skew mitigation/);
      assert.match(md, /## Copilot Q&A Turns/);
      assert.match(md, /### Q: How do you handle regional failover\?/);
      assert.match(md, /### Summary: Call Summary/);
      assert.match(md, /## Ask AI Thread/);
      assert.match(md, /### Ask AI Question/);
      assert.match(md, /### Ask AI Answer/);
      assert.match(md, /## Transcript/);
      assert.match(
        md,
        /- `00:14` \*\*Interviewer\*\*: Let's design a multi-region payment ledger\./,
      );
      assert.match(
        md,
        /- `00:38` \*\*Me\*\*: I'd separate the append-only WAL from read projections\./,
      );
    });

    it("handles debrief-only snapshots cleanly", () => {
      const session = makeSession({
        reason: "manual",
        debrief: {
          keyMoments: [],
          strengths: [],
          gaps: [],
          followUpItems: [],
          rawMarkdown: "### Summary\n\nSolid behavioral stories.",
          generatedAt: Date.UTC(2026, 3, 15, 15, 0, 0),
        },
      });

      const md = formatArchivedSessionMarkdown(session);
      assert.match(md, /Saved session/);
      assert.match(md, /## Interview Debrief/);
      assert.match(md, /Solid behavioral stories\./);
      assert.doesNotMatch(md, /## Transcript/);
    });

    it("handles completion-only snapshots when segments, turns, and askMessages are empty", () => {
      const session = makeSession({
        reason: "clear-transcript",
        completion: "Fallback completion answer with **key points**.",
      });

      const md = formatArchivedSessionMarkdown(session);
      assert.match(md, /Auto-archived on Clear/);
      assert.match(md, /## Notes/);
      assert.match(md, /Fallback completion answer with \*\*key points\*\*\./);
    });
  });

  describe("formatArchivedSessionsMarkdown", () => {
    it("returns empty string for empty list", () => {
      assert.equal(formatArchivedSessionsMarkdown([]), "");
    });

    it("formats multiple sessions separated by horizontal rules", () => {
      const s1 = makeSession({
        id: "s1",
        title: "Session One",
        completion: "A",
      });
      const s2 = makeSession({
        id: "s2",
        title: "Session Two",
        completion: "B",
      });
      const md = formatArchivedSessionsMarkdown(
        [s1, s2],
        new Date(Date.UTC(2026, 3, 15)),
      );
      assert.match(md, /^# Archived Interview Sessions/m);
      assert.match(md, /2 sessions/);
      assert.match(md, /# Session One/);
      assert.match(md, /# Session Two/);
      assert.match(md, /\n---\n/);
    });
  });

  describe("filename sanitization", () => {
    it("sanitizes special characters and falls back for empty titles", () => {
      assert.equal(
        sanitizeSessionFilename('L6: Staff/Backend <System> "Design"? *2026*'),
        "l6-staff-backend-system-design-2026",
      );
      assert.equal(sanitizeSessionFilename("///:::   "), "interview-session");
    });

    it("builds single and bulk export filenames", () => {
      const fixedDate = new Date(Date.UTC(2026, 3, 15));
      const s1 = makeSession({ title: "API Design: Rate Limiter!" });
      const s2 = makeSession({ id: "s2", title: "Behavioral" });
      assert.equal(
        buildSessionExportFilename([s1], "md", fixedDate),
        "api-design-rate-limiter-2026-04-15.md",
      );
      assert.equal(
        buildSessionExportFilename([s1, s2], "md", fixedDate),
        "interview-sessions-2026-04-15.md",
      );
    });
  });

  describe("buildPrintableSessionHtml", () => {
    it("escapes untrusted HTML for XSS safety and enforces script-free CSP", () => {
      const xssMd = [
        '# <script>alert("xss")</script>',
        "",
        '<img src=x onerror="alert(1)" />',
        "",
        "Click [safe](https://example.com) or [bad](javascript:alert(1)).",
      ].join("\n");

      const html = buildPrintableSessionHtml(
        xssMd,
        '<script>evil()</script> & "Quotes"',
      );

      assert.match(
        html,
        /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; font-src 'none';">/,
      );
      assert.doesNotMatch(html, /<script>/i);
      assert.doesNotMatch(html, /<img\s/i);
      assert.doesNotMatch(html, /href="javascript:/i);
      assert.match(
        html,
        /<title>&lt;script&gt;evil\(\)&lt;\/script&gt; &amp; &quot;Quotes&quot;<\/title>/,
      );
      assert.match(
        html,
        /<h1>&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;<\/h1>/,
      );
      assert.match(
        html,
        /<a href="https:\/\/example\.com" rel="noopener noreferrer nofollow">safe<\/a>/,
      );
    });
  });

  describe("exportArchivedSessions and printHtmlInSandboxedIframe", () => {
    const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

    const restoreGlobals = () => {
      for (const [key, desc] of savedGlobals.entries()) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      savedGlobals.clear();
    };

    const setGlobal = (key: string, value: unknown) => {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    };

    afterEach(() => {
      restoreGlobals();
    });

    it("guards against empty session lists", () => {
      assert.equal(exportArchivedSessions("markdown", []), false);
      assert.equal(exportArchivedSessions("pdf", []), false);
    });

    it("downloads a sanitized .md file for markdown export", () => {
      const win = new Window();
      setGlobal("window", win);
      setGlobal("document", win.document);

      let createdBlob: Blob | null = null;
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      URL.createObjectURL = (blob: Blob | MediaSource) => {
        createdBlob = blob as Blob;
        return "blob:test-md";
      };
      URL.revokeObjectURL = () => {};

      let clickedDownload = "";
      const origCreateElement = win.document.createElement.bind(win.document);
      win.document.createElement = ((tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === "a") {
          el.click = () => {
            clickedDownload = (el as unknown as HTMLAnchorElement).download;
          };
        }
        return el;
      }) as typeof win.document.createElement;

      try {
        const ok = exportArchivedSessions("markdown", [
          makeSession({ title: "System Design: Queues?", completion: "Notes" }),
        ]);
        assert.equal(ok, true);
        assert.ok(createdBlob);
        assert.match(
          clickedDownload,
          /^system-design-queues-\d{4}-\d{2}-\d{2}\.md$/,
        );
      } finally {
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
        void win.close();
      }
    });

    it("creates a sandboxed iframe and cleans up object URL on cleanup/afterprint", () => {
      type MockIframe = {
        attrs: Record<string, string>;
        style: Record<string, string>;
        src: string;
        removed: boolean;
        onload: (() => void) | null;
        onerror: (() => void) | null;
        contentWindow: {
          focused: boolean;
          printed: boolean;
          afterprintHandlers: Array<() => void>;
          addEventListener: (event: string, fn: () => void) => void;
          focus: () => void;
          print: () => void;
        };
        setAttribute: (k: string, v: string) => void;
        remove: () => void;
      };

      const appended: MockIframe[] = [];
      const mockDoc = {
        createElement: (tag: string) => {
          assert.equal(tag, "iframe");
          const iframe: MockIframe = {
            attrs: {},
            style: {},
            src: "",
            removed: false,
            onload: null,
            onerror: null,
            contentWindow: {
              focused: false,
              printed: false,
              afterprintHandlers: [],
              addEventListener(event: string, fn: () => void) {
                if (event === "afterprint") this.afterprintHandlers.push(fn);
              },
              focus() {
                this.focused = true;
              },
              print() {
                this.printed = true;
              },
            },
            setAttribute(k: string, v: string) {
              this.attrs[k] = v;
            },
            remove() {
              this.removed = true;
            },
          };
          return iframe;
        },
        body: {
          appendChild: (node: MockIframe) => {
            appended.push(node);
            return node;
          },
        },
      };
      setGlobal("document", mockDoc);

      const revoked: string[] = [];
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      URL.createObjectURL = () => "blob:test-pdf";
      URL.revokeObjectURL = (url: string) => {
        revoked.push(url);
      };

      const registered = new Set<() => void>();
      try {
        const cleanup = printHtmlInSandboxedIframe(
          "<html><body>Hi</body></html>",
          {
            timeoutMs: 60_000,
            onRegisterCleanup: (fn) => registered.add(fn),
            onUnregisterCleanup: (fn) => registered.delete(fn),
          },
        );

        assert.equal(appended.length, 1);
        const iframe = appended[0];
        assert.equal(iframe.attrs.sandbox, "allow-same-origin allow-modals");
        assert.equal(iframe.src, "blob:test-pdf");
        assert.equal(registered.size, 1);

        // Simulate iframe load -> focus + print + afterprint cleanup
        iframe.onload?.();
        assert.equal(iframe.contentWindow.focused, true);
        assert.equal(iframe.contentWindow.printed, true);
        assert.equal(iframe.contentWindow.afterprintHandlers.length, 1);

        iframe.contentWindow.afterprintHandlers[0]();
        assert.equal(iframe.removed, true);
        assert.deepEqual(revoked, ["blob:test-pdf"]);
        assert.equal(registered.size, 0);

        // Idempotent second cleanup does not revoke twice
        cleanup();
        assert.equal(revoked.length, 1);
      } finally {
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
      }
    });
  });
});
