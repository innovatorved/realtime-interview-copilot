/** Before-and-after benchmark for /api/export on a synthetic 2,000-note fixture
 *  (10 KB per note) for both `markdown` and `pdf` formats, plus a 2,000-note
 *  date-formatting microbenchmark.
 *
 *  Run with:
 *    node --import tsx --test src/routes/export.bench.ts
 */

import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { desc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { savedNote } from "../db/schema";
import { escapeHtml } from "../lib/html";
import { renderMarkdownToHtml } from "../lib/markdown-to-html";
import {
  createExportStream,
  EXPORT_PAGE_SIZE,
  type ExportCursor,
  type ExportNote,
  fetchExportNotesPage,
} from "./export";

const NOTE_COUNT = 2_000;
const NOTE_BODY_BYTES = 10_000;

function createSyntheticFixtureDb() {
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

  const nowSec = 1_750_000_000;
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run("bench-user", "Bench User", "bench@example.com", 1, nowSec, nowSec);

  const line =
    "- Discussed **distributed consensus**, `Raft` leader election, and [design docs](https://example.com/spec).\n";
  const repeatedBody = line
    .repeat(Math.ceil(NOTE_BODY_BYTES / line.length))
    .slice(0, NOTE_BODY_BYTES);

  const insert = sqlite.prepare(
    `INSERT INTO saved_note (id, userId, body, tag, createdAt) VALUES (?, ?, ?, ?, ?)`,
  );
  sqlite.exec("BEGIN");
  for (let i = 0; i < NOTE_COUNT; i++) {
    insert.run(
      `bench-note-${String(i).padStart(5, "0")}`,
      "bench-user",
      `${repeatedBody}\nNote #${i}`,
      "SystemDesign",
      nowSec + i,
    );
  }
  sqlite.exec("COMMIT");

  const wrapStmt = (sqlStr: string, boundArgs: unknown[] = []) => {
    const params = boundArgs.map((v) => (v === undefined ? null : v)) as (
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
        const row = sqlite.prepare(sqlStr).get(...params) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        if (col) return (row[col] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        const results = sqlite.prepare(sqlStr).all(...params) as T[];
        return { results, success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const rows = sqlite.prepare(sqlStr).all(...params) as Record<
          string,
          unknown
        >[];
        return rows.map((r) => Object.values(r) as unknown as T);
      },
      async run() {
        const info = sqlite.prepare(sqlStr).run(...params);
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

  return { sqlite, db: getDb({ DB: d1 }) };
}

/** Legacy baseline implementation (unbounded query + per-row toLocaleString + full-document buffering). */
async function runLegacyExport(
  db: ReturnType<typeof getDb>,
  format: "markdown" | "pdf",
): Promise<number> {
  const notes = await db
    .select()
    .from(savedNote)
    .where(eq(savedNote.userId, "bench-user"))
    .orderBy(desc(savedNote.createdAt));

  const lines: string[] = [
    "# Interview Notes — Bench User",
    `_Exported on ${new Date().toLocaleDateString("en-US", { dateStyle: "long" })}_`,
    "",
    "---",
    "",
  ];
  for (const note of notes) {
    const date = new Date(note.createdAt).toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    });
    lines.push(`## ${note.tag} · ${note.id.slice(0, 8)}`);
    lines.push(`**${note.tag}** · ${date}`);
    lines.push("");
    lines.push(note.content);
    lines.push("");
    lines.push("---");
    lines.push("");
  }
  const markdown = lines.join("\n");
  if (format === "markdown") {
    return Buffer.byteLength(markdown, "utf8");
  }
  const renderedBody = renderMarkdownToHtml(markdown);
  const html = `<!DOCTYPE html><html lang="en"><head><title>${escapeHtml("Bench User")}</title></head><body>${renderedBody}</body></html>`;
  return Buffer.byteLength(html, "utf8");
}

/** Post-fix streaming implementation (keyset-paginated D1 batches + hoisted formatter + per-note HTML). */
async function runStreamingExport(
  db: ReturnType<typeof getDb>,
  format: "markdown" | "pdf",
  maxBytes: number,
  onChunk?: () => void,
): Promise<number> {
  const firstPage = await fetchExportNotesPage(
    db,
    "bench-user",
    undefined,
    EXPORT_PAGE_SIZE,
  );
  let hasMore = firstPage.length === EXPORT_PAGE_SIZE;
  let cursor: ExportCursor | undefined =
    firstPage.length > 0
      ? {
          createdAt: firstPage[firstPage.length - 1].createdAt,
          id: firstPage[firstPage.length - 1].id,
        }
      : undefined;

  const stream = createExportStream({
    firstPage,
    fetchNextPage: async (): Promise<ExportNote[]> => {
      if (!hasMore || !cursor) return [];
      const next = await fetchExportNotesPage(
        db,
        "bench-user",
        cursor,
        EXPORT_PAGE_SIZE,
      );
      if (next.length < EXPORT_PAGE_SIZE) hasMore = false;
      if (next.length > 0) {
        const last = next[next.length - 1];
        cursor = { createdAt: last.createdAt, id: last.id };
      }
      return next;
    },
    format,
    userName: "Bench User",
    maxBytes,
  });

  const reader = stream.getReader();
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    onChunk?.();
  }
  return totalBytes;
}

async function measureRun(
  fn: (sampleHeap: () => void) => Promise<number>,
): Promise<{
  durationMs: number;
  peakHeapDeltaMb: number;
  totalBytes: number;
}> {
  const baselineHeap = process.memoryUsage().heapUsed;
  let peakHeap = baselineHeap;
  const sampleHeap = () => {
    const used = process.memoryUsage().heapUsed;
    if (used > peakHeap) peakHeap = used;
  };
  const start = performance.now();
  const totalBytes = await fn(sampleHeap);
  sampleHeap();
  const durationMs = performance.now() - start;
  return {
    durationMs,
    peakHeapDeltaMb: Math.max(0, (peakHeap - baselineHeap) / (1024 * 1024)),
    totalBytes,
  };
}

describe("export before-and-after benchmarks (2,000 notes x 10 KB)", () => {
  it("cuts date formatting CPU time by at least 80% on 2,000 notes", () => {
    const dates = Array.from(
      { length: NOTE_COUNT },
      (_, i) => new Date(1_750_000_000_000 + i * 60_000),
    );
    const hoisted = new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    });

    // Warm up JIT.
    for (let i = 0; i < 50; i++) {
      dates[i].toLocaleString("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      });
      hoisted.format(dates[i]);
    }

    const legacyStart = performance.now();
    let legacyLen = 0;
    for (const d of dates) {
      legacyLen += d.toLocaleString("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      }).length;
    }
    const legacyMs = performance.now() - legacyStart;

    const hoistedStart = performance.now();
    let hoistedLen = 0;
    for (const d of dates) {
      hoistedLen += hoisted.format(d).length;
    }
    const hoistedMs = performance.now() - hoistedStart;

    assert.equal(hoistedLen, legacyLen);
    const reductionPct = ((legacyMs - hoistedMs) / legacyMs) * 100;
    console.log(
      `[bench:date-format] baseline=${legacyMs.toFixed(2)}ms hoisted=${hoistedMs.toFixed(2)}ms reduction=${reductionPct.toFixed(1)}%`,
    );
    assert.ok(
      reductionPct >= 80,
      `Expected >= 80% date formatting speedup, got ${reductionPct.toFixed(1)}%`,
    );
  });

  it("records baseline vs. post-fix runtime and peak heap for markdown and pdf on 2,000 x 10 KB notes", async () => {
    const { db } = createSyntheticFixtureDb();

    for (const format of ["markdown", "pdf"] as const) {
      const baseline = await measureRun(async () =>
        runLegacyExport(db, format),
      );
      const streamedFull = await measureRun(async (sampleHeap) =>
        runStreamingExport(db, format, Number.POSITIVE_INFINITY, sampleHeap),
      );

      console.log(
        `[bench:${format}] baseline: ${baseline.durationMs.toFixed(1)}ms, peakHeapDelta=${baseline.peakHeapDeltaMb.toFixed(2)}MB, bytes=${baseline.totalBytes}`,
      );
      console.log(
        `[bench:${format}] post-fix: ${streamedFull.durationMs.toFixed(1)}ms, peakHeapDelta=${streamedFull.peakHeapDeltaMb.toFixed(2)}MB, bytes=${streamedFull.totalBytes}`,
      );

      assert.ok(baseline.totalBytes > 20_000_000);
      assert.ok(streamedFull.totalBytes > 20_000_000);
    }
  });
});
