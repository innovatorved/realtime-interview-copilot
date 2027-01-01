import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import { getDb } from "../db";
import { savedNote } from "../db/schema";
import type { Env } from "../env";
import { _setSessionLoaderForTest } from "../middleware/auth";
import {
  buildExportMarkdown,
  createExportStream,
  EXPORT_PAGE_SIZE,
  type ExportNote,
  fetchExportNotesPage,
  handleExport,
  MAX_NOTE_IDS_PER_EXPORT,
} from "./export";

interface QueryLogEntry {
  sql: string;
  rowCount: number;
}

function createTestD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE user (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      emailVerified INTEGER NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );
    CREATE TABLE saved_note (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      tag TEXT NOT NULL DEFAULT 'Copilot',
      createdAt INTEGER NOT NULL
    );
    CREATE INDEX saved_note_user_created_idx ON saved_note (userId, createdAt);
  `);

  const nowSec = Math.floor(Date.now() / 1000);
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run("user-1", "Alex Chen", "alex@example.com", 1, nowSec, nowSec);
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run("user-2", "Sam Lee", "sam@example.com", 1, nowSec, nowSec);

  const queryLog: QueryLogEntry[] = [];

  const wrapStmt = (sqlStr: string, boundArgs: unknown[] = []) => {
    const normalize = (v: unknown) => (v === undefined ? null : v);
    const params = boundArgs.map(normalize) as (
      | string
      | number
      | bigint
      | Uint8Array
      | null
    )[];
    return {
      bind(...args: unknown[]) {
        return wrapStmt(sqlStr, args);
      },
      async first<T = Record<string, unknown>>(
        col?: string,
      ): Promise<T | null> {
        const stmt = sqlite.prepare(sqlStr);
        const row = stmt.get(...params) as Record<string, unknown> | undefined;
        queryLog.push({ sql: sqlStr, rowCount: row ? 1 : 0 });
        if (!row) return null;
        if (col) return (row[col] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        const stmt = sqlite.prepare(sqlStr);
        const results = stmt.all(...params) as T[];
        queryLog.push({ sql: sqlStr, rowCount: results.length });
        return { results, success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const stmt = sqlite.prepare(sqlStr);
        const rows = stmt.all(...params) as Record<string, unknown>[];
        queryLog.push({ sql: sqlStr, rowCount: rows.length });
        return rows.map((r) => Object.values(r) as unknown as T);
      },
      async run() {
        const stmt = sqlite.prepare(sqlStr);
        const info = stmt.run(...params);
        return {
          results: [],
          success: true,
          meta: { changes: Number(info.changes ?? 0) },
        };
      },
    };
  };

  const d1 = {
    prepare(sqlStr: string) {
      return wrapStmt(sqlStr);
    },
    async batch(stmts: ReturnType<typeof wrapStmt>[]) {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
    async exec(sqlStr: string) {
      sqlite.exec(sqlStr);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;

  return { sqlite, d1, db: getDb({ DB: d1 }), queryLog };
}

function makeEnv(d1: D1Database): Env {
  return {
    DB: d1,
    CONFIG_KV: {
      async get() {
        return "1";
      },
      async put() {},
    },
    ADMIN_EMAILS: "",
  } as unknown as Env;
}

function makeCtx(): ExecutionContext {
  return {
    waitUntil() {},
    passThroughOnException() {},
  } as unknown as ExecutionContext;
}

function makeExportRequest(body: unknown): Request {
  return new Request("https://api.example.com/api/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function mockAuthedUser(user = { id: "user-1", name: "Alex Chen" }) {
  _setSessionLoaderForTest(async () => ({
    user: {
      id: user.id,
      name: user.name,
      email: "alex@example.com",
      isApproved: true,
      isBanned: false,
    },
  }));
}

function insertNotes(
  sqlite: DatabaseSync,
  rows: Array<{
    id: string;
    userId: string;
    body: string;
    tag?: string;
    createdAtSec: number;
  }>,
) {
  const stmt = sqlite.prepare(
    `INSERT INTO saved_note (id, userId, body, tag, createdAt) VALUES (?, ?, ?, ?, ?)`,
  );
  for (const r of rows) {
    stmt.run(r.id, r.userId, r.body, r.tag ?? "Copilot", r.createdAtSec);
  }
}

async function readStreamText(stream: ReadableStream<Uint8Array>): Promise<{
  text: string;
  totalBytes: number;
  chunkCount: number;
}> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let totalBytes = 0;
  let chunkCount = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    chunkCount++;
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return { text, totalBytes, chunkCount };
}

afterEach(() => {
  _setSessionLoaderForTest();
});

describe("/api/export streaming & keyset pagination", () => {
  it("returns HTTP 404 before streaming starts when user has 0 notes", async () => {
    const { d1 } = createTestD1();
    mockAuthedUser();

    for (const format of ["markdown", "pdf"] as const) {
      const res = await handleExport(
        makeExportRequest({ format }),
        makeEnv(d1),
        makeCtx(),
      );
      assert.equal(res.status, 404);
      assert.deepEqual(await res.json(), { error: "No notes found to export" });
    }

    const emptyIdsRes = await handleExport(
      makeExportRequest({ format: "markdown", noteIds: [] }),
      makeEnv(d1),
      makeCtx(),
    );
    assert.equal(emptyIdsRes.status, 404);
    assert.deepEqual(await emptyIdsRes.json(), {
      error: "No notes found to export",
    });
  });

  it("streams all notes newest-first across multiple keyset pages with explicit LIMIT on every D1 query", async () => {
    const { sqlite, d1, queryLog } = createTestD1();
    mockAuthedUser();

    const totalNotes = EXPORT_PAGE_SIZE * 2 + 35; // 135 notes -> 3 pages
    const baseSec = 1_750_000_000;
    const rows = Array.from({ length: totalNotes }, (_, i) => ({
      id: `note-${String(i).padStart(4, "0")}`,
      userId: "user-1",
      body: `Body for note ${i}`,
      tag: i % 2 === 0 ? "SystemDesign" : "Behavioral",
      createdAtSec: baseSec + i,
    }));
    // Add another user's note to verify user isolation.
    rows.push({
      id: "other-user-note",
      userId: "user-2",
      body: "Secret note from user-2",
      tag: "Private",
      createdAtSec: baseSec + 9999,
    });
    insertNotes(sqlite, rows);

    const res = await handleExport(
      makeExportRequest({ format: "markdown" }),
      makeEnv(d1),
      makeCtx(),
    );
    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get("Content-Type"),
      "text/markdown; charset=utf-8",
    );
    assert.match(
      res.headers.get("Content-Disposition") ?? "",
      /^attachment; filename="interview-notes-\d{4}-\d{2}-\d{2}\.md"$/,
    );

    const text = await res.text();
    assert.ok(text.startsWith("# Interview Notes — Alex Chen\n"));
    assert.ok(!text.includes("Secret note from user-2"));

    // Verify every user-1 note appears once in strict newest-first order.
    let lastPos = -1;
    for (let i = totalNotes - 1; i >= 0; i--) {
      const marker = `Body for note ${i}\n`;
      const pos = text.indexOf(marker);
      assert.ok(pos > lastPos, `Expected note ${i} in newest-first order`);
      assert.equal(
        text.indexOf(marker, pos + 1),
        -1,
        `Note ${i} must appear only once`,
      );
      lastPos = pos;
    }

    // Verify every D1 query against saved_note enforced LIMIT and bounded rows.
    const noteQueries = queryLog.filter((q) => q.sql.includes("saved_note"));
    assert.equal(noteQueries.length, 3);
    for (const q of noteQueries) {
      assert.match(
        q.sql,
        /\blimit\b/i,
        `Expected LIMIT clause in query: ${q.sql}`,
      );
      assert.ok(
        q.rowCount <= EXPORT_PAGE_SIZE,
        `Expected <= ${EXPORT_PAGE_SIZE} rows, got ${q.rowCount}`,
      );
    }
  });

  it("returns every note with identical createdAt timestamps exactly once with no duplicates or skipped rows", async () => {
    const { sqlite, d1, db } = createTestD1();
    mockAuthedUser();

    const sameTimestampSec = 1_750_000_500;
    const totalNotes = EXPORT_PAGE_SIZE * 2 + 20; // 120 notes all at exact same timestamp
    const expectedIds: string[] = [];
    const rows = Array.from({ length: totalNotes }, (_, i) => {
      const id = `same-ts-${String(i).padStart(4, "0")}`;
      expectedIds.push(id);
      return {
        id,
        userId: "user-1",
        body: `Identical timestamp body ${id}`,
        tag: "Copilot",
        createdAtSec: sameTimestampSec,
      };
    });
    insertNotes(sqlite, rows);

    // Direct pagination check via fetchExportNotesPage.
    const collected: ExportNote[] = [];
    let cursor: { createdAt: Date; id: string } | undefined;
    while (true) {
      const page = await fetchExportNotesPage(
        db,
        "user-1",
        cursor,
        EXPORT_PAGE_SIZE,
      );
      if (page.length === 0) break;
      collected.push(...page);
      if (page.length < EXPORT_PAGE_SIZE) break;
      const last = page[page.length - 1];
      cursor = { createdAt: last.createdAt, id: last.id };
    }

    const expectedDesc = [...expectedIds].sort((a, b) =>
      a < b ? 1 : a > b ? -1 : 0,
    );
    assert.equal(collected.length, totalNotes);
    assert.deepEqual(
      collected.map((n) => n.id),
      expectedDesc,
    );

    // Also verify end-to-end through handleExport.
    const res = await handleExport(
      makeExportRequest({ format: "markdown" }),
      makeEnv(d1),
      makeCtx(),
    );
    assert.equal(res.status, 200);
    const md = await res.text();
    for (const id of expectedDesc) {
      const marker = `Identical timestamp body ${id}\n`;
      const firstIdx = md.indexOf(marker);
      assert.ok(firstIdx >= 0, `Missing note ${id}`);
      assert.equal(
        md.indexOf(marker, firstIdx + 1),
        -1,
        `Duplicate note ${id}`,
      );
    }
  });

  it("streams printable HTML for pdf format with script-free CSP and HTML escaping", async () => {
    const { sqlite, d1 } = createTestD1();
    mockAuthedUser({
      id: "user-1",
      name: 'Alex <script>alert("xss")</script>',
    });

    insertNotes(sqlite, [
      {
        id: "pdf-note-2",
        userId: "user-1",
        body: "```ts\nconst unclosed = true;",
        tag: "Code",
        createdAtSec: 1_750_000_200,
      },
      {
        id: "pdf-note-1",
        userId: "user-1",
        body: "Hello **world** <img src=x onerror=alert(1)> [docs](https://example.com)",
        tag: "Security",
        createdAtSec: 1_750_000_100,
      },
    ]);

    const res = await handleExport(
      makeExportRequest({ format: "pdf" }),
      makeEnv(d1),
      makeCtx(),
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");

    const html = await res.text();
    assert.ok(html.startsWith("<!DOCTYPE html>"));
    assert.ok(html.endsWith("\n</body>\n</html>"));
    assert.ok(
      html.includes(
        `content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; font-src 'none';"`,
      ),
    );
    // User name and content must be escaped — no raw <script> or <img tags.
    assert.ok(!html.includes("<script>"));
    assert.ok(!html.includes("<img "));
    assert.ok(
      html.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"),
    );
    assert.ok(html.includes("<strong>world</strong>"));
    assert.ok(
      html.includes(
        `<a href="https://example.com" rel="noopener noreferrer nofollow">docs</a>`,
      ),
    );
    // Because each note is rendered independently, an unclosed code fence in
    // pdf-note-2 does not swallow pdf-note-1's heading.
    assert.ok(html.includes("<h2>Security · pdf-note</h2>"));
  });

  it("validates explicit noteIds and enforces LIMIT on inArray chunk queries", async () => {
    const { sqlite, d1, queryLog } = createTestD1();
    mockAuthedUser();

    insertNotes(sqlite, [
      {
        id: "sel-1",
        userId: "user-1",
        body: "Selected one",
        createdAtSec: 1_750_000_010,
      },
      {
        id: "sel-2",
        userId: "user-1",
        body: "Selected two",
        createdAtSec: 1_750_000_020,
      },
      {
        id: "sel-other",
        userId: "user-2",
        body: "Other user note",
        createdAtSec: 1_750_000_030,
      },
    ]);

    // Over MAX_NOTE_IDS_PER_EXPORT -> 400.
    const tooManyIds = Array.from(
      { length: MAX_NOTE_IDS_PER_EXPORT + 1 },
      (_, i) => `id-${i}`,
    );
    const overLimitRes = await handleExport(
      makeExportRequest({ format: "markdown", noteIds: tooManyIds }),
      makeEnv(d1),
      makeCtx(),
    );
    assert.equal(overLimitRes.status, 400);

    // Valid selection (with duplicate + other user's ID).
    const res = await handleExport(
      makeExportRequest({
        format: "markdown",
        noteIds: ["sel-1", "sel-2", "sel-1", "sel-other"],
      }),
      makeEnv(d1),
      makeCtx(),
    );
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(text.includes("Selected two"));
    assert.ok(text.includes("Selected one"));
    assert.ok(!text.includes("Other user note"));
    assert.ok(text.indexOf("Selected two") < text.indexOf("Selected one"));

    const noteQueries = queryLog.filter((q) => q.sql.includes("saved_note"));
    assert.ok(noteQueries.length >= 1);
    for (const q of noteQueries) {
      assert.match(q.sql, /\blimit\b/i);
    }
  });

  it("enforces the byte budget and appends a truncation notice for both markdown and pdf", async () => {
    const notes: ExportNote[] = Array.from({ length: 20 }, (_, i) => ({
      id: `cap-note-${i}`,
      tag: "Copilot",
      content: `Note ${i}: ${"x".repeat(400)}`,
      createdAt: new Date(1_750_000_000_000 + i * 1000),
    }));

    const mdMaxBytes = 1500;
    const mdStream = createExportStream({
      firstPage: notes,
      fetchNextPage: async () => [],
      format: "markdown",
      userName: "Alex Chen",
      exportedAt: new Date("2026-06-01T12:00:00Z"),
      maxBytes: mdMaxBytes,
    });
    const mdOut = await readStreamText(mdStream);
    assert.ok(
      mdOut.totalBytes <= mdMaxBytes,
      `Expected <= ${mdMaxBytes} bytes, got ${mdOut.totalBytes}`,
    );
    assert.ok(mdOut.text.includes("Export truncated:"));
    assert.ok(mdOut.text.includes("Note 0:"));
    assert.ok(!mdOut.text.includes("Note 19:"));

    const pdfMaxBytes = 3500;
    const pdfStream = createExportStream({
      firstPage: notes,
      fetchNextPage: async () => [],
      format: "pdf",
      userName: "Alex Chen",
      exportedAt: new Date("2026-06-01T12:00:00Z"),
      maxBytes: pdfMaxBytes,
    });
    const pdfOut = await readStreamText(pdfStream);
    assert.ok(
      pdfOut.totalBytes <= pdfMaxBytes,
      `Expected <= ${pdfMaxBytes} bytes, got ${pdfOut.totalBytes}`,
    );
    assert.ok(pdfOut.text.includes("Export truncated:"));
    assert.ok(pdfOut.text.endsWith("\n</body>\n</html>"));
    assert.ok(!pdfOut.text.includes("Note 19:"));
  });

  it("buildExportMarkdown matches streamed markdown output byte-for-byte", async () => {
    const exportedAt = new Date("2026-06-01T12:00:00Z");
    const notes: ExportNote[] = [
      {
        id: "abcdef12-3456",
        tag: "Copilot",
        content: "First note body",
        createdAt: new Date("2026-05-30T15:30:00Z"),
      },
      {
        id: "98765432-10ab",
        tag: "Summary",
        content: "Second note body",
        createdAt: new Date("2026-05-29T09:15:00Z"),
      },
    ];

    const expected = buildExportMarkdown(notes, "Alex Chen", exportedAt);
    const stream = createExportStream({
      firstPage: [notes[0]],
      fetchNextPage: (() => {
        let called = false;
        return async () => {
          if (called) return [];
          called = true;
          return [notes[1]];
        };
      })(),
      format: "markdown",
      userName: "Alex Chen",
      exportedAt,
    });
    const { text } = await readStreamText(stream);
    assert.equal(text, expected);
  });

  it("regression guard: export.ts never reintroduces per-row toLocaleString/toLocaleDateString or unbounded savedNote queries", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/routes/export.ts"),
      "utf8",
    );

    // Must not call toLocaleString or toLocaleDateString (must use hoisted Intl.DateTimeFormat).
    assert.equal(
      /\.toLocale(?:Date|Time)?String\s*\(/.test(source),
      false,
      "export.ts must use hoisted Intl.DateTimeFormat instead of toLocaleString/toLocaleDateString",
    );
    assert.match(
      source,
      /new Intl\.DateTimeFormat\(/,
      "export.ts must hoist Intl.DateTimeFormat instances",
    );

    // Every `.from(savedNote)` query chain must include `.limit(`.
    const savedNoteQueryMatches = source.matchAll(
      /\.from\(savedNote\)[\s\S]*?;/g,
    );
    let queryCount = 0;
    for (const match of savedNoteQueryMatches) {
      queryCount++;
      assert.match(
        match[0],
        /\.limit\(/,
        `Found savedNote query without .limit():\n${match[0]}`,
      );
    }
    assert.ok(
      queryCount >= 2,
      `Expected at least 2 savedNote queries in export.ts, found ${queryCount}`,
    );

    // Sanity check schema import stays wired.
    assert.ok(savedNote);
  });
});
