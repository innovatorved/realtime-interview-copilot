import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { getDb } from "./db";
import type { Env } from "./env";
import worker from "./index";
import { runDbMaintenance, USAGE_EVENT_RETENTION_MS } from "./lib/maintenance";
import {
  getByokUsage30d,
  getSystemUsageSummary,
  getUsagePerModel,
  getUsageTimeseries,
  recordUsage,
  toHourBucketStart,
} from "./usage";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0022_PATH = resolve(
  __dirname,
  "../drizzle/0022_add_usage_event_rollup_and_composite_indexes.sql",
);

function applyMigration0022(sqlite: DatabaseSync) {
  const sql = readFileSync(MIGRATION_0022_PATH, "utf8");
  for (const chunk of sql.split("--> statement-breakpoint")) {
    const trimmed = chunk.trim();
    if (trimmed) sqlite.exec(trimmed);
  }
}

function createSqliteD1(opts: { withMigration0022?: boolean } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE user (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      emailVerified INTEGER NOT NULL,
      role TEXT DEFAULT 'user',
      isApproved INTEGER DEFAULT 0,
      isBanned INTEGER DEFAULT 0,
      banReason TEXT,
      image TEXT,
      lastActiveAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );
    CREATE TABLE session (
      id TEXT PRIMARY KEY,
      expiresAt INTEGER NOT NULL,
      token TEXT NOT NULL UNIQUE,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      ipAddress TEXT,
      userAgent TEXT,
      userId TEXT NOT NULL REFERENCES user(id)
    );
    CREATE TABLE verification (
      id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      value TEXT NOT NULL,
      expiresAt INTEGER NOT NULL,
      createdAt INTEGER,
      updatedAt INTEGER
    );
    CREATE TABLE usage_event (
      id TEXT PRIMARY KEY,
      userId TEXT,
      userEmail TEXT,
      action TEXT NOT NULL,
      flag TEXT,
      model TEXT,
      promptChars INTEGER DEFAULT 0,
      responseChars INTEGER DEFAULT 0,
      durationMs INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      errorCode TEXT,
      ipAddress TEXT,
      userAgent TEXT,
      metadata TEXT,
      createdAt INTEGER NOT NULL
    );
    CREATE INDEX usage_event_user_created_idx ON usage_event(userId, createdAt);
    CREATE INDEX usage_event_action_idx ON usage_event(action);
    CREATE INDEX usage_event_created_idx ON usage_event(createdAt);
    CREATE INDEX usage_event_status_idx ON usage_event(status);
  `);

  if (opts.withMigration0022 !== false) {
    applyMigration0022(sqlite);
  }

  const executedSql: string[] = [];
  const batchSizes: number[] = [];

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
        executedSql.push(sqlStr);
        const row = sqlite.prepare(sqlStr).get(...params) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        if (col) return (row[col] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        executedSql.push(sqlStr);
        const results = sqlite.prepare(sqlStr).all(...params) as T[];
        return { results, success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        executedSql.push(sqlStr);
        const rows = sqlite.prepare(sqlStr).all(...params) as Record<
          string,
          unknown
        >[];
        return rows.map((r) => Object.values(r) as unknown as T);
      },
      async run() {
        executedSql.push(sqlStr);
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
      batchSizes.push(stmts.length);
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
    async exec(sqlStr: string) {
      sqlite.exec(sqlStr);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;

  return { sqlite, d1, executedSql, batchSizes };
}

function createExecCtx() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      pending.push(Promise.resolve(p));
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    flush: async () => {
      await Promise.all(pending);
    },
  };
}

describe("usage_event_rollup write & read paths", () => {
  it("batches usage_event insert and usage_event_rollup upsert atomically in recordUsage", async () => {
    const { sqlite, d1, batchSizes } = createSqliteD1();
    const { ctx, flush } = createExecCtx();
    const req = new Request(
      "https://realtime-worker-api-prod.vedgupta.in/api/usage/report",
      {
        headers: { "user-agent": "RIC-Desktop/1.0" },
      },
    );

    recordUsage(
      { DB: d1 },
      ctx,
      req,
      { id: "u1", email: "u1@example.com" },
      "completion",
      {
        model: "gpt-4o-mini",
        promptChars: 120,
        responseChars: 80,
        durationMsOverride: 250,
        status: "ok",
        metadata: { provider: "openai", host: "API.OpenAI.com" },
      },
    );

    recordUsage(
      { DB: d1 },
      ctx,
      req,
      { id: "u2", email: "u2@example.com" },
      "completion",
      {
        model: "gpt-4o-mini",
        promptChars: 200,
        responseChars: 150,
        durationMsOverride: 400,
        status: "error",
        metadata: { provider: "openai", host: "api.openai.com" },
      },
    );

    // Empty model/provider/host normalized to "" so repeated writes upsert into the same PK row.
    recordUsage(
      { DB: d1 },
      ctx,
      req,
      { id: "u1", email: "u1@example.com" },
      "terms_accepted",
      {},
    );
    recordUsage(
      { DB: d1 },
      ctx,
      req,
      { id: "u2", email: "u2@example.com" },
      "terms_accepted",
      {
        model: null,
        metadata: { provider: null, host: null },
      },
    );

    await flush();

    // Every recordUsage call executes exactly one db.batch([insertRaw, upsertRollup]).
    assert.deepEqual(batchSizes, [2, 2, 2, 2]);

    const rawCount = (
      sqlite.prepare("SELECT COUNT(*) AS n FROM usage_event").get() as {
        n: number;
      }
    ).n;
    assert.equal(rawCount, 4);

    const rollups = sqlite
      .prepare(
        `SELECT action, model, provider, host, events, errors, promptChars, responseChars, durationMs, audioSeconds
         FROM usage_event_rollup
         ORDER BY action ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    assert.equal(rollups.length, 2);
    assert.deepEqual(
      { ...rollups[0] },
      {
        action: "completion",
        model: "gpt-4o-mini",
        provider: "openai",
        host: "api.openai.com",
        events: 2,
        errors: 1,
        promptChars: 320,
        responseChars: 230,
        durationMs: 650,
        audioSeconds: 0,
      },
    );
    assert.deepEqual(
      { ...rollups[1] },
      {
        action: "terms_accepted",
        model: "",
        provider: "",
        host: "",
        events: 2,
        errors: 0,
        promptChars: 0,
        responseChars: 0,
        durationMs: 0,
        audioSeconds: 0,
      },
    );
  });

  it("matches raw usage_event aggregation across getByokUsage30d, getSystemUsageSummary, getUsagePerModel, and getUsageTimeseries", async () => {
    const { sqlite, d1 } = createSqliteD1({ withMigration0022: false });
    const nowSec = Math.floor(Date.now() / 1000);
    const insertRaw = sqlite.prepare(`
      INSERT INTO usage_event (id, userId, userEmail, action, model, promptChars, responseChars, durationMs, status, metadata, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const seedRows = [
      [
        "e1",
        "u1",
        "u1@ex.com",
        "completion",
        "gpt-4o-mini",
        100,
        50,
        200,
        "ok",
        JSON.stringify({ provider: "openai", host: "api.openai.com" }),
        nowSec - 7200,
      ],
      [
        "e2",
        "u1",
        "u1@ex.com",
        "completion",
        "gpt-4o-mini",
        300,
        120,
        450,
        "error",
        JSON.stringify({ provider: "openai", host: "API.OPENAI.COM" }),
        nowSec - 7100,
      ],
      [
        "e3",
        "u2",
        "u2@ex.com",
        "completion",
        "llama-3.3-70b-versatile",
        500,
        400,
        320,
        "ok",
        JSON.stringify({ provider: "openai_compatible", host: "api.groq.com" }),
        nowSec - 3600,
      ],
      [
        "e4",
        "u2",
        "u2@ex.com",
        "stt_session",
        "gpt-4o-mini-transcribe",
        0,
        0,
        1000,
        "ok",
        JSON.stringify({
          provider: "openai",
          host: "api.openai.com",
          audioSeconds: 45,
        }),
        nowSec - 3500,
      ],
      [
        "e5",
        "u3",
        "u3@ex.com",
        "ask_mic",
        "nova-3",
        0,
        0,
        800,
        "ok",
        JSON.stringify({
          provider: "deepgram",
          host: "api.deepgram.com",
          audioSeconds: 30,
        }),
        nowSec - 1800,
      ],
      [
        "e6",
        "u3",
        "u3@ex.com",
        "terms_accepted",
        null,
        0,
        0,
        0,
        "ok",
        "not-valid-json",
        nowSec - 600,
      ],
      // Outside 30d window (40 days ago): must be excluded from 30d summaries.
      [
        "e7",
        "u9",
        "u9@ex.com",
        "completion",
        "gpt-4o",
        999,
        999,
        999,
        "error",
        JSON.stringify({ provider: "openai", host: "api.openai.com" }),
        nowSec - 40 * 86400,
      ],
    ] as const;

    for (const r of seedRows) insertRaw.run(...r);

    // Apply migration 0022 to populate usage_event_rollup from usage_event.
    applyMigration0022(sqlite);

    const db = getDb({ DB: d1 });
    const since30d = new Date((nowSec - 30 * 86400) * 1000);

    const byok = await getByokUsage30d(db, since30d);
    assert.equal(byok.completions30d, 3);
    assert.equal(byok.sttSessions30d, 2);
    assert.equal(byok.audioSeconds30d, 75);
    assert.equal(byok.errorEvents30d, 1);
    assert.deepEqual(byok.llmSplit, { openai: 2, openaiCompatible: 1 });
    assert.deepEqual(byok.sttSplit, { openai: 1, deepgram: 1 });
    assert.deepEqual(byok.topModels[0], {
      model: "gpt-4o-mini",
      action: "completion",
      events: 2,
    });
    assert.deepEqual(byok.topHosts[0], { host: "api.openai.com", events: 3 });

    const sysSummary = await getSystemUsageSummary(db, since30d);
    assert.deepEqual(sysSummary.totals, {
      events: 6,
      promptChars: 900,
      responseChars: 570,
      durationMs: 2770,
      errors: 1,
      uniqueUsers: 3,
    });

    const sysModels = await getUsagePerModel(db, since30d);
    assert.equal(sysModels.length, 4);
    assert.deepEqual(sysModels[0], {
      action: "completion",
      model: "gpt-4o-mini",
      events: 2,
      errors: 1,
    });

    // Per-user queries remain exact on usage_event.
    const userModels = await getUsagePerModel(db, since30d, "u1");
    assert.deepEqual(userModels, [
      { action: "completion", model: "gpt-4o-mini", events: 2, errors: 1 },
    ]);

    const sysSeries = await getUsageTimeseries(d1, since30d, 86400);
    const totalSeriesEvents = sysSeries.reduce(
      (sum, row) => sum + Number(row.events),
      0,
    );
    assert.equal(totalSeriesEvents, 6);

    const userSeries = await getUsageTimeseries(d1, since30d, 86400, "u1");
    const totalUserSeriesEvents = userSeries.reduce(
      (sum, row) => sum + Number(row.events),
      0,
    );
    assert.equal(totalUserSeriesEvents, 2);
  });
});

describe("migration 0022 idempotency and runDbMaintenance 90-day pruning", () => {
  it("backfills trailing 90 days idempotently and excludes rows older than 90 days", () => {
    const { sqlite } = createSqliteD1({ withMigration0022: false });
    const nowSec = Math.floor(Date.now() / 1000);
    const bucketSec = Math.floor((nowSec - 3600) / 3600) * 3600;

    const insert = sqlite.prepare(`
      INSERT INTO usage_event (id, userId, action, model, promptChars, responseChars, durationMs, status, metadata, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Two events in the same hour with NULL and "" model/provider/host must merge into one rollup row.
    insert.run(
      "r1",
      "u1",
      "terms_accepted",
      null,
      10,
      20,
      30,
      "ok",
      null,
      bucketSec + 10,
    );
    insert.run(
      "r2",
      "u2",
      "terms_accepted",
      "",
      5,
      15,
      25,
      "error",
      JSON.stringify({ provider: "", host: "  " }),
      bucketSec + 20,
    );
    // Row older than 90 days (95 days ago) must be excluded from backfill.
    insert.run(
      "r-old",
      "u1",
      "completion",
      "gpt-4o",
      100,
      100,
      100,
      "ok",
      null,
      nowSec - 95 * 86400,
    );

    // Run migration twice to verify strict idempotency.
    applyMigration0022(sqlite);
    applyMigration0022(sqlite);

    const rows = sqlite
      .prepare("SELECT * FROM usage_event_rollup")
      .all() as Array<Record<string, unknown>>;

    assert.equal(rows.length, 1);
    assert.deepEqual(
      { ...rows[0] },
      {
        bucketStart: bucketSec,
        action: "terms_accepted",
        model: "",
        provider: "",
        host: "",
        events: 2,
        errors: 1,
        promptChars: 15,
        responseChars: 35,
        durationMs: 55,
        audioSeconds: 0,
      },
    );
  });

  it("prunes raw usage_event rows older than 90 days in runDbMaintenance while retaining recent rows", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const nowSec = Math.floor(Date.now() / 1000);
    const retentionSec = Math.floor(USAGE_EVENT_RETENTION_MS / 1000);

    sqlite
      .prepare(
        `INSERT INTO usage_event (id, action, status, createdAt) VALUES (?, ?, ?, ?), (?, ?, ?, ?)`,
      )
      .run(
        "old-ev",
        "completion",
        "ok",
        nowSec - retentionSec - 3600,
        "recent-ev",
        "completion",
        "ok",
        nowSec - 3600,
      );

    await runDbMaintenance(getDb({ DB: d1 }));

    const remaining = sqlite
      .prepare("SELECT id FROM usage_event")
      .all() as Array<{ id: string }>;
    assert.deepEqual(
      remaining.map((r) => r.id),
      ["recent-ev"],
    );
  });
});

describe("adminImportantEvents query deduplication & SQLite EXPLAIN QUERY PLAN", () => {
  it("computes total in adminImportantEvents from perAction without a duplicate COUNT(*) query", async () => {
    const { sqlite, d1, executedSql } = createSqliteD1();
    const nowSec = Math.floor(Date.now() / 1000);

    sqlite
      .prepare(
        `INSERT INTO user (id, name, email, emailVerified, role, isApproved, isBanned, createdAt, updatedAt)
         VALUES ('admin-1', 'Admin', 'admin@vedgupta.in', 1, 'admin', 1, 0, ?, ?)`,
      )
      .run(nowSec, nowSec);
    sqlite
      .prepare(
        `INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId)
         VALUES ('sess-1', ?, 'tok_admin_important_events', ?, ?, 'admin-1')`,
      )
      .run(nowSec + 3600, nowSec, nowSec);
    sqlite
      .prepare(
        `INSERT INTO usage_event (id, userId, action, status, createdAt)
         VALUES ('ie1', 'admin-1', 'completion', 'ok', ?),
                ('ie2', 'admin-1', 'completion', 'error', ?),
                ('ie3', 'admin-1', 'stt_session', 'ok', ?)`,
      )
      .run(nowSec - 30, nowSec - 20, nowSec - 10);

    executedSql.length = 0;
    const { ctx } = createExecCtx();
    const env = {
      DB: d1,
      BETTER_AUTH_SECRET: "test-secret-with-at-least-thirty-two-chars!!",
      BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in",
      ADMIN_EMAILS: "admin@vedgupta.in",
    } as Env;

    const res = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/important-events?limit=10",
        {
          method: "GET",
          headers: {
            Origin: "https://admin.copilot.vedgupta.in",
            "X-Requested-With": "RIC-Admin",
            Authorization: "Bearer tok_admin_important_events",
          },
        },
      ),
      env,
      ctx,
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      events: unknown[];
      total: number;
      perAction: Array<{ action: string; events: number; errors: number }>;
    };
    assert.equal(body.total, 3);
    assert.equal(body.events.length, 3);

    const usageEventQueries = executedSql.filter((s) =>
      s.includes('"usage_event"'),
    );
    // Only 2 queries against usage_event: paginated rows + grouped perAction (no separate COUNT(*)).
    assert.equal(usageEventQueries.length, 2);
  });

  it("verifies SQLite EXPLAIN QUERY PLAN for rollup range scans and composite index scans", () => {
    const { sqlite } = createSqliteD1();
    const sinceBucket = Math.floor(
      toHourBucketStart(new Date(Date.now() - 30 * 86_400_000)).getTime() /
        1000,
    );

    const planOf = (sql: string, params: (string | number)[]) =>
      (
        sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{
          detail: string;
        }>
      )
        .map((r) => r.detail)
        .join("\n");

    const byokTotalsPlan = planOf(
      `SELECT COALESCE(SUM(events), 0) FROM usage_event_rollup WHERE bucketStart >= ?`,
      [sinceBucket],
    );
    assert.match(
      byokTotalsPlan,
      /SEARCH usage_event_rollup USING INDEX .*bucketStart>\?/,
    );

    const summaryPlan = planOf(
      `SELECT action, COALESCE(SUM(events), 0) FROM usage_event_rollup WHERE bucketStart >= ? GROUP BY action`,
      [sinceBucket],
    );
    assert.match(
      summaryPlan,
      /SEARCH usage_event_rollup USING INDEX .*bucketStart>\?/,
    );

    const eventsByActionPlan = planOf(
      `SELECT id FROM usage_event WHERE action = ? ORDER BY createdAt DESC LIMIT 50`,
      ["completion"],
    );
    assert.match(eventsByActionPlan, /usage_event_action_created_idx/);
    assert.doesNotMatch(eventsByActionPlan, /USE TEMP B-TREE FOR ORDER BY/);

    const eventsByStatusPlan = planOf(
      `SELECT id FROM usage_event WHERE status = ? ORDER BY createdAt DESC LIMIT 50`,
      ["error"],
    );
    assert.match(eventsByStatusPlan, /usage_event_status_created_idx/);
    assert.doesNotMatch(eventsByStatusPlan, /USE TEMP B-TREE FOR ORDER BY/);

    const importantSingleActionPlan = planOf(
      `SELECT id FROM usage_event WHERE action IN (?) ORDER BY createdAt DESC LIMIT 50`,
      ["completion"],
    );
    assert.match(importantSingleActionPlan, /usage_event_action_created_idx/);
    assert.doesNotMatch(
      importantSingleActionPlan,
      /USE TEMP B-TREE FOR ORDER BY/,
    );
  });
});
