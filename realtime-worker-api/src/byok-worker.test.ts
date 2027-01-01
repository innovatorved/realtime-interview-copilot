import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { Env } from "./env";
import worker from "./index";
import {
  CLIENT_TRACKED_ACTIONS,
  IMPORTANT_EVENT_ACTIONS,
} from "./plugins/self-hosted-admin/constants";
import { handleCompletion } from "./routes/completion";

function createSqliteD1(): { sqlite: DatabaseSync; d1: D1Database } {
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
    CREATE TABLE account (
      id TEXT PRIMARY KEY,
      accountId TEXT NOT NULL,
      providerId TEXT NOT NULL,
      userId TEXT NOT NULL REFERENCES user(id),
      accessToken TEXT,
      refreshToken TEXT,
      idToken TEXT,
      accessTokenExpiresAt INTEGER,
      refreshTokenExpiresAt INTEGER,
      scope TEXT,
      password TEXT,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );
    CREATE TABLE verification (
      id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      value TEXT NOT NULL,
      expiresAt INTEGER NOT NULL,
      createdAt INTEGER,
      updatedAt INTEGER
    );
    CREATE TABLE rate_limit (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      windowStart INTEGER NOT NULL,
      expiresAt INTEGER NOT NULL
    );
    CREATE TABLE admin_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updatedAt INTEGER NOT NULL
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
    CREATE INDEX usage_event_action_created_idx ON usage_event(action, createdAt);
    CREATE INDEX usage_event_status_created_idx ON usage_event(status, createdAt);
    CREATE TABLE usage_event_rollup (
      bucketStart INTEGER NOT NULL,
      action TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT '',
      host TEXT NOT NULL DEFAULT '',
      events INTEGER NOT NULL DEFAULT 0,
      errors INTEGER NOT NULL DEFAULT 0,
      promptChars INTEGER NOT NULL DEFAULT 0,
      responseChars INTEGER NOT NULL DEFAULT 0,
      durationMs INTEGER NOT NULL DEFAULT 0,
      audioSeconds INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(bucketStart, action, model, provider, host)
    );
    CREATE TABLE live_session (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      userEmail TEXT,
      surface TEXT,
      ipAddress TEXT,
      userAgent TEXT,
      startedAt INTEGER NOT NULL,
      lastSeenAt INTEGER NOT NULL,
      endedAt INTEGER,
      endedBy TEXT,
      endReason TEXT,
      deepgramKeyId TEXT,
      deepgramProjectId TEXT,
      eventCount INTEGER NOT NULL DEFAULT 0,
      metadata TEXT
    );
  `);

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
        if (!row) return null;
        if (col) return (row[col] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        const stmt = sqlite.prepare(sqlStr);
        const results = stmt.all(...params) as T[];
        return { results, success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const stmt = sqlite.prepare(sqlStr);
        const rows = stmt.all(...params) as Record<string, unknown>[];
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

  return { sqlite, d1 };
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

function seedUserAndSession(
  sqlite: DatabaseSync,
  opts: {
    userId: string;
    email: string;
    name: string;
    role: "admin" | "user";
    isApproved: boolean;
    isBanned?: boolean;
    banReason?: string | null;
    token?: string;
    sessionId?: string;
  },
) {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + 3600;
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, role, isApproved, isBanned, banReason, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.userId,
      opts.name,
      opts.email,
      opts.role,
      opts.isApproved ? 1 : 0,
      opts.isBanned ? 1 : 0,
      opts.banReason ?? null,
      nowSec,
      nowSec,
    );
  if (opts.token && opts.sessionId) {
    sqlite
      .prepare(
        `INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(opts.sessionId, expSec, opts.token, nowSec, nowSec, opts.userId);
  }
}

function createTestEnv(d1: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: d1,
    BETTER_AUTH_SECRET: "test-secret-with-at-least-thirty-two-chars!!",
    BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in",
    ADMIN_EMAILS: "admin@vedgupta.in",
    ...overrides,
  } as Env;
}

describe("retired server-paid AI endpoints (410 BYOK_REQUIRED)", () => {
  it("returns 410 BYOK_REQUIRED from retired completion & deepgram endpoints without calling upstream fetch", async () => {
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("Upstream fetch must not be called");
    }) as typeof fetch;

    try {
      const { d1 } = createSqliteD1();
      const env = createTestEnv(d1);
      const { ctx } = createExecCtx();

      const expected = {
        error:
          "Server-managed AI keys are retired. Please update Meeting Copilot and enter your own OpenAI, OpenAI-compatible, or Deepgram API keys in Settings.",
        code: "BYOK_REQUIRED",
        updateRequired: true,
      };

      const compRes = await handleCompletion(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/completion",
          {
            method: "POST",
          },
        ),
        env,
        ctx,
      );
      assert.equal(compRes.status, 410);
      assert.deepEqual(await compRes.json(), expected);

      const dgRes = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/deepgram",
          {
            method: "POST",
          },
        ),
        env,
        ctx,
      );
      assert.equal(dgRes.status, 410);
      assert.deepEqual(await dgRes.json(), expected);

      const dgAskRes = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/deepgram/ask",
          {
            method: "GET",
          },
        ),
        env,
        ctx,
      );
      assert.equal(dgAskRes.status, 410);
      assert.deepEqual(await dgAskRes.json(), expected);

      const routerRes = await worker.fetch(
        new Request("https://realtime-worker-api-prod.vedgupta.in/completion", {
          method: "POST",
          headers: {
            Origin: "https://copilot.vedgupta.in",
            "X-Requested-With": "RIC-Desktop",
          },
        }),
        env,
        ctx,
      );
      assert.equal(routerRes.status, 410);
      assert.equal(
        routerRes.headers.get("Access-Control-Allow-Origin"),
        "https://copilot.vedgupta.in",
      );
      assert.deepEqual(await routerRes.json(), expected);

      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("POST /api/usage/report & GET /api/usage/me (quota-free)", () => {
  it("requires auth, rejects secret patterns, records durationMs + metadata, bumps live_session, and returns quota-free usage summary", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const userId = "user-byok-1";
    const sessionToken = "tok_valid_user_session_123456";
    seedUserAndSession(sqlite, {
      userId,
      email: "user@example.com",
      name: "Test User",
      role: "user",
      isApproved: true,
      token: sessionToken,
      sessionId: "auth-sess-1",
    });

    const liveSessId = "live-sess-byok-1";
    const nowSec = Math.floor(Date.now() / 1000);
    sqlite
      .prepare(
        `INSERT INTO live_session (id, userId, userEmail, surface, startedAt, lastSeenAt, eventCount)
         VALUES (?, ?, ?, 'electron', ?, ?, 0)`,
      )
      .run(liveSessId, userId, "user@example.com", nowSec - 60, nowSec - 60);

    const limiterKeys: string[] = [];
    const env = createTestEnv(d1, {
      COMPLETION_LIMITER: {
        async limit({ key }: { key: string }) {
          limiterKeys.push(key);
          return { success: true };
        },
      } as unknown as RateLimit,
    });

    const authedHeaders = {
      "Content-Type": "application/json",
      Origin: "https://copilot.vedgupta.in",
      "X-Requested-With": "RIC-Desktop",
      Authorization: `Bearer ${sessionToken}`,
    };

    // 1. Unauthenticated -> 401
    {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/usage/report",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: "https://copilot.vedgupta.in",
              "X-Requested-With": "RIC-Desktop",
            },
            body: JSON.stringify({
              action: "completion",
              provider: "openai",
              model: "gpt-4o-mini",
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 401);
    }

    // 2. Reject secret patterns in model / host / errorCode -> 400
    for (const badPatch of [
      { model: "sk-proj1234567890abcdef" },
      { model: "gsk_1234567890abcdef1234" },
      { host: "Bearer my-secret-token" },
      { errorCode: "Token deadbeef12345" },
      { errorCode: "gsk_leak9876543210abcd" },
      { errorCode: "openai-insecure-api-key.sk-abc" },
    ]) {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/usage/report",
          {
            method: "POST",
            headers: authedHeaders,
            body: JSON.stringify({
              action: "completion",
              provider: "openai",
              model: "gpt-4o-mini",
              ...badPatch,
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 400);
    }

    // 3. Valid completion report -> stores durationMs & metadata
    {
      const { ctx, flush } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/usage/report",
          {
            method: "POST",
            headers: authedHeaders,
            body: JSON.stringify({
              action: "completion",
              flag: "COPILOT",
              provider: "openai",
              model: "gpt-4o-mini",
              host: "api.openai.com",
              promptChars: 512,
              responseChars: 240,
              durationMs: 1450,
              status: "ok",
              hasImage: true,
              imageCount: 1,
              surface: "compact",
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
      await flush();
    }

    // 4. Valid stt_session report with sessionId -> bumps live_session
    {
      const { ctx, flush } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/usage/report",
          {
            method: "POST",
            headers: authedHeaders,
            body: JSON.stringify({
              action: "stt_session",
              provider: "deepgram",
              model: "nova-3",
              host: "api.deepgram.com",
              audioSeconds: 45,
              durationMs: 45_000,
              status: "ok",
              sessionId: liveSessId,
              surface: "electron",
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      await flush();
    }

    assert.ok(limiterKeys.every((k) => k === `usage_report:${userId}`));

    const usageRows = sqlite
      .prepare(
        `SELECT action, model, durationMs, status, metadata FROM usage_event ORDER BY rowid ASC`,
      )
      .all() as Array<{
      action: string;
      model: string;
      durationMs: number;
      status: string;
      metadata: string;
    }>;
    assert.equal(usageRows.length, 2);
    assert.equal(usageRows[0].action, "completion");
    assert.equal(usageRows[0].durationMs, 1450);
    const meta0 = JSON.parse(usageRows[0].metadata);
    assert.equal(meta0.keyMode, "byok_local");
    assert.equal(meta0.provider, "openai");
    assert.equal(meta0.hasImage, true);
    assert.equal(meta0.surface, "compact");

    assert.equal(usageRows[1].action, "stt_session");
    assert.equal(usageRows[1].durationMs, 45_000);
    const meta1 = JSON.parse(usageRows[1].metadata);
    assert.equal(meta1.sessionId, liveSessId);
    assert.equal(meta1.audioSeconds, 45);

    // 5. GET /api/usage/me returns quota-free usage summary
    {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/usage/me?window=30d",
          {
            method: "GET",
            headers: authedHeaders,
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.window, "30d");
      assert.equal("quota" in body, false);
      assert.ok(body.totals);
      assert.equal(body.audioSeconds, 45);
      assert.equal((body.totals as Record<string, unknown>).audioSeconds, 45);
      assert.equal((body.totals as Record<string, unknown>).completions, 1);
      assert.equal((body.totals as Record<string, unknown>).sttSessions, 1);
      assert.ok(Array.isArray(body.perAction));
      assert.deepEqual(body.providerSplit, {
        llm: { openai: 1, openaiCompatible: 0 },
        stt: { openai: 0, deepgram: 1 },
      });
      assert.ok(Array.isArray(body.perModel));
      assert.equal((body.perModel as unknown[]).length, 2);
      assert.ok(Array.isArray(body.timeseries));
    }
  });

  it("aggregates audioSeconds, providerSplit, perModel, and timeseries per user while preserving auth & approval gates", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const env = createTestEnv(d1);

    const approvedToken = "tok_usage_approved_123456";
    seedUserAndSession(sqlite, {
      userId: "user-usage-approved",
      email: "approved@example.com",
      name: "Approved User",
      role: "user",
      isApproved: true,
      token: approvedToken,
      sessionId: "sess-usage-approved",
    });

    const pendingToken = "tok_usage_pending_123456";
    seedUserAndSession(sqlite, {
      userId: "user-usage-pending",
      email: "pending@example.com",
      name: "Pending User",
      role: "user",
      isApproved: false,
      token: pendingToken,
      sessionId: "sess-usage-pending",
    });

    const otherToken = "tok_usage_other_123456";
    seedUserAndSession(sqlite, {
      userId: "user-usage-other",
      email: "other@example.com",
      name: "Other User",
      role: "user",
      isApproved: true,
      token: otherToken,
      sessionId: "sess-usage-other",
    });

    const nowSec = Math.floor(Date.now() / 1000);
    sqlite
      .prepare(
        `INSERT INTO usage_event
          (id, userId, userEmail, action, model, promptChars, responseChars, durationMs, status, metadata, createdAt)
         VALUES
          ('u1', 'user-usage-approved', 'approved@example.com', 'completion', 'gpt-6-luna', 1200, 600, 900, 'ok', ?, ?),
          ('u2', 'user-usage-approved', 'approved@example.com', 'completion', 'gpt-6-luna', 800, 0, 400, 'error', ?, ?),
          ('u3', 'user-usage-approved', 'approved@example.com', 'completion', 'qwen2.5-coder', 500, 300, 350, 'ok', ?, ?),
          ('u4', 'user-usage-approved', 'approved@example.com', 'stt_session', 'nova-3', 0, 0, 120000, 'ok', ?, ?),
          ('u5', 'user-usage-approved', 'approved@example.com', 'ask_mic', 'gpt-live-transcribe', 0, 0, 30000, 'ok', ?, ?),
          ('u6', 'user-usage-other', 'other@example.com', 'completion', 'gpt-6-luna', 9999, 9999, 1000, 'ok', ?, ?)`,
      )
      .run(
        JSON.stringify({ provider: "openai", host: "api.openai.com" }),
        nowSec - 120,
        JSON.stringify({ provider: "openai", host: "api.openai.com" }),
        nowSec - 90,
        JSON.stringify({
          provider: "openai_compatible",
          host: "localhost:11434",
        }),
        nowSec - 60,
        JSON.stringify({
          provider: "deepgram",
          host: "api.deepgram.com",
          audioSeconds: 120,
        }),
        nowSec - 45,
        JSON.stringify({
          provider: "openai",
          host: "api.openai.com",
          audioSeconds: 30,
        }),
        nowSec - 30,
        JSON.stringify({ provider: "openai", host: "api.openai.com" }),
        nowSec - 15,
      );

    // 1. Unauthenticated caller is rejected with 401
    {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/usage/me?window=24h",
          { method: "GET" },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 401);
    }

    // 2. Unapproved caller is rejected with 403 PENDING_APPROVAL
    {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/usage/me?window=24h",
          {
            method: "GET",
            headers: { Authorization: `Bearer ${pendingToken}` },
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 403);
      const errBody = (await res.json()) as { code?: string };
      assert.equal(errBody.code, "PENDING_APPROVAL");
    }

    // 3. Approved caller receives accurate user-scoped audioSeconds, providerSplit, perModel, and timeseries
    {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/usage/me?window=24h",
          {
            method: "GET",
            headers: { Authorization: `Bearer ${approvedToken}` },
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        window: string;
        audioSeconds: number;
        totals: {
          events: number;
          completions: number;
          sttSessions: number;
          audioSeconds: number;
          errors: number;
        };
        providerSplit: {
          llm: { openai: number; openaiCompatible: number };
          stt: { openai: number; deepgram: number };
        };
        perModel: Array<{
          model: string;
          action: string;
          provider: string;
          host: string | null;
          events: number;
          promptChars: number;
          responseChars: number;
          audioSeconds: number;
          errors: number;
        }>;
        timeseries: Array<{
          bucket: number;
          events: number;
          completions: number;
          audioSeconds: number;
        }>;
      };

      assert.equal(body.window, "24h");
      assert.equal(body.audioSeconds, 150);
      assert.equal(body.totals.events, 5);
      assert.equal(body.totals.completions, 3);
      assert.equal(body.totals.sttSessions, 2);
      assert.equal(body.totals.audioSeconds, 150);
      assert.equal(body.totals.errors, 1);

      assert.deepEqual(body.providerSplit, {
        llm: { openai: 2, openaiCompatible: 1 },
        stt: { openai: 1, deepgram: 1 },
      });

      assert.equal(body.perModel.length, 4);
      const gptRow = body.perModel.find((r) => r.model === "gpt-6-luna");
      assert.ok(gptRow);
      assert.equal(gptRow.provider, "openai");
      assert.equal(gptRow.host, "api.openai.com");
      assert.equal(gptRow.events, 2);
      assert.equal(gptRow.promptChars, 2000);
      assert.equal(gptRow.responseChars, 600);
      assert.equal(gptRow.audioSeconds, 0);
      assert.equal(gptRow.errors, 1);

      const ollamaRow = body.perModel.find((r) => r.model === "qwen2.5-coder");
      assert.ok(ollamaRow);
      assert.equal(ollamaRow.provider, "openai_compatible");
      assert.equal(ollamaRow.host, "localhost:11434");
      assert.equal(ollamaRow.events, 1);

      const dgRow = body.perModel.find((r) => r.model === "nova-3");
      assert.ok(dgRow);
      assert.equal(dgRow.provider, "deepgram");
      assert.equal(dgRow.audioSeconds, 120);

      const totalSeriesCompletions = body.timeseries.reduce(
        (sum, p) => sum + Number(p.completions ?? 0),
        0,
      );
      const totalSeriesAudio = body.timeseries.reduce(
        (sum, p) => sum + Number(p.audioSeconds ?? 0),
        0,
      );
      assert.equal(totalSeriesCompletions, 3);
      assert.equal(totalSeriesAudio, 150);
    }
  });
});

describe("self-hosted-admin BYOK control plane", () => {
  it("serves enriched /overview, quota-free /list-users & /get-user, healthy /health, and clean /live-session-terminate", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const adminId = "admin-1";
    const adminToken = "tok_admin_session_123456";
    seedUserAndSession(sqlite, {
      userId: adminId,
      email: "admin@vedgupta.in",
      name: "Admin",
      role: "admin",
      isApproved: true,
      token: adminToken,
      sessionId: "sess-admin-1",
    });

    const userId = "user-target-1";
    seedUserAndSession(sqlite, {
      userId,
      email: "candidate@example.com",
      name: "Candidate",
      role: "user",
      isApproved: true,
      token: "tok_candidate_session_1",
      sessionId: "sess-candidate-1",
    });

    const pendingUserId = "user-pending-1";
    seedUserAndSession(sqlite, {
      userId: pendingUserId,
      email: "pending@example.com",
      name: "Pending Applicant",
      role: "user",
      isApproved: false,
      isBanned: false,
    });

    const nowSec = Math.floor(Date.now() / 1000);
    sqlite
      .prepare(
        `INSERT INTO usage_event (id, userId, userEmail, action, model, durationMs, status, metadata, createdAt)
         VALUES
           ('ev1', ?, 'candidate@example.com', 'stt_session', 'gpt-4o-mini-transcribe', 1000, 'ok', ?, ?),
           ('ev2', ?, 'candidate@example.com', 'ask_mic', 'nova-3', 800, 'ok', ?, ?),
           ('ev3', ?, 'candidate@example.com', 'completion', 'gpt-4o-mini', 500, 'error', ?, ?),
           ('ev4', ?, 'candidate@example.com', 'completion', 'llama-3.3-70b-versatile', 420, 'ok', ?, ?)`,
      )
      .run(
        userId,
        JSON.stringify({
          keyMode: "byok_local",
          provider: "openai",
          host: "api.openai.com",
          audioSeconds: 30,
        }),
        nowSec - 10,
        userId,
        JSON.stringify({
          keyMode: "byok_local",
          provider: "deepgram",
          host: "api.deepgram.com",
          audioSeconds: 20,
        }),
        nowSec - 5,
        userId,
        JSON.stringify({
          keyMode: "byok_local",
          provider: "openai",
          host: "api.openai.com",
        }),
        nowSec - 3,
        userId,
        JSON.stringify({
          keyMode: "byok_local",
          provider: "openai_compatible",
          host: "api.groq.com",
        }),
        nowSec - 2,
      );
    sqlite.exec(`
      INSERT INTO usage_event_rollup (
        bucketStart, action, model, provider, host,
        events, errors, promptChars, responseChars, durationMs, audioSeconds
      )
      SELECT
        (createdAt / 3600) * 3600,
        action,
        COALESCE(model, ''),
        CASE WHEN json_valid(metadata) AND json_type(metadata, '$.provider') = 'text' THEN TRIM(json_extract(metadata, '$.provider')) ELSE '' END,
        CASE WHEN json_valid(metadata) AND json_type(metadata, '$.host') = 'text' THEN LOWER(TRIM(json_extract(metadata, '$.host'))) ELSE '' END,
        COUNT(*),
        COALESCE(SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END), 0),
        COALESCE(SUM(COALESCE(promptChars, 0)), 0),
        COALESCE(SUM(COALESCE(responseChars, 0)), 0),
        COALESCE(SUM(COALESCE(durationMs, 0)), 0),
        COALESCE(SUM(CASE WHEN json_valid(metadata) AND CAST(COALESCE(json_extract(metadata, '$.audioSeconds'), 0) AS INTEGER) > 0 THEN CAST(json_extract(metadata, '$.audioSeconds') AS INTEGER) ELSE 0 END), 0)
      FROM usage_event
      GROUP BY 1, 2, 3, 4, 5
    `);

    const liveSessId = "live-sess-byok-null-dg";
    const liveMeta = JSON.stringify({
      key_mode: "byok_local",
      stt_provider: "openai",
      stt_model: "gpt-4o-mini-transcribe",
      llm_model: "gpt-4o-mini",
    });
    sqlite
      .prepare(
        `INSERT INTO live_session (id, userId, userEmail, surface, startedAt, lastSeenAt, deepgramKeyId, deepgramProjectId, eventCount, metadata)
         VALUES (?, ?, 'candidate@example.com', 'electron', ?, ?, NULL, NULL, 2, ?)`,
      )
      .run(liveSessId, userId, nowSec - 120, nowSec - 30, liveMeta);

    const env = createTestEnv(d1);
    const adminHeaders = {
      Origin: "https://admin.copilot.vedgupta.in",
      "X-Requested-With": "RIC-Admin",
      Authorization: `Bearer ${adminToken}`,
    };

    // 1. /self-hosted-admin/health -> healthy without server keys
    {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/health",
          { method: "GET", headers: adminHeaders },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        status: string;
        keyMode: string;
        checks: Record<string, { ok: boolean; latencyMs: number }>;
      };
      assert.equal(body.status, "healthy");
      assert.equal(body.keyMode, "byok_local");
      assert.equal(body.checks.database.ok, true);
      assert.equal("geminiKey" in body.checks, false);
      assert.equal("deepgramKey" in body.checks, false);
    }

    // 2. /self-hosted-admin/overview -> enriched stats, pendingUsers, runtime.byokUsage
    {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/overview",
          { method: "GET", headers: adminHeaders },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        stats: {
          totalUsers: number;
          approvedUsers: number;
          pendingApproval: number;
          bannedUsers: number;
          activeLiveSessions: number;
        };
        pendingUsers: Array<{ id: string; email: string; name: string }>;
        runtime: {
          keyMode: string;
          byokUsage: {
            completions30d: number;
            sttSessions30d: number;
            audioSeconds30d: number;
            errorEvents30d: number;
            llmSplit: { openai: number; openaiCompatible: number };
            sttSplit: { openai: number; deepgram: number };
            topModels: Array<{ model: string; action: string; events: number }>;
            topHosts: Array<{ host: string; events: number }>;
          };
        };
      };
      assert.equal(body.stats.totalUsers, 3);
      assert.equal(body.stats.approvedUsers, 2);
      assert.equal(body.stats.pendingApproval, 1);
      assert.equal(body.stats.bannedUsers, 0);
      assert.equal(body.stats.activeLiveSessions, 0);
      assert.equal(body.pendingUsers.length, 1);
      assert.equal(body.pendingUsers[0].id, pendingUserId);
      assert.equal(body.runtime.keyMode, "byok_local");
      assert.equal(body.runtime.byokUsage.completions30d, 2);
      assert.equal(body.runtime.byokUsage.sttSessions30d, 2);
      assert.equal(body.runtime.byokUsage.audioSeconds30d, 50);
      assert.equal(body.runtime.byokUsage.errorEvents30d, 1);
      assert.deepEqual(body.runtime.byokUsage.llmSplit, {
        openai: 1,
        openaiCompatible: 1,
      });
      assert.deepEqual(body.runtime.byokUsage.sttSplit, {
        openai: 1,
        deepgram: 1,
      });
      assert.equal(body.runtime.byokUsage.topModels.length, 4);
      assert.deepEqual(body.runtime.byokUsage.topHosts[0], {
        host: "api.openai.com",
        events: 2,
      });
    }

    // 3. /self-hosted-admin/list-users & /get-user -> quota-free contracts
    {
      const { ctx } = createExecCtx();
      const listRes = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/list-users",
          { method: "GET", headers: adminHeaders },
        ),
        env,
        ctx,
      );
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as {
        users: Array<Record<string, unknown>>;
        total: number;
      };
      assert.equal(listBody.total, 3);
      assert.equal("quota" in listBody.users[0], false);
      assert.ok("role" in listBody.users[0]);

      const getRes = await worker.fetch(
        new Request(
          `https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/get-user?userId=${userId}`,
          { method: "GET", headers: adminHeaders },
        ),
        env,
        ctx,
      );
      assert.equal(getRes.status, 200);
      const getBody = (await getRes.json()) as Record<string, unknown> & {
        activeLiveSessions: number;
        usage: { perModel: unknown[] };
      };
      assert.equal("quota" in getBody, false);
      assert.equal("modelParamsOverride" in getBody, false);
      assert.equal("notesCount" in getBody, false);
      assert.equal("hasInterviewContext" in getBody, false);
      assert.equal(getBody.activeLiveSessions, 0);
      assert.ok(Array.isArray(getBody.usage.perModel));
      assert.equal(getBody.usage.perModel.length, 4);
    }

    // 4. /self-hosted-admin/usage/summary and /usage/user include perModel
    {
      const { ctx } = createExecCtx();
      const sumRes = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/usage/summary?window=30d",
          { method: "GET", headers: adminHeaders },
        ),
        env,
        ctx,
      );
      assert.equal(sumRes.status, 200);
      const sumBody = (await sumRes.json()) as {
        perModel: Array<{
          action: string;
          model: string | null;
          events: number;
          errors: number;
        }>;
      };
      assert.equal(sumBody.perModel.length, 4);
      const compEntry = sumBody.perModel.find(
        (m) => m.action === "completion" && m.model === "gpt-4o-mini",
      );
      assert.deepEqual(compEntry, {
        action: "completion",
        model: "gpt-4o-mini",
        events: 1,
        errors: 1,
      });

      const usrRes = await worker.fetch(
        new Request(
          `https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/usage/user?userId=${userId}&window=30d`,
          { method: "GET", headers: adminHeaders },
        ),
        env,
        ctx,
      );
      assert.equal(usrRes.status, 200);
      const usrBody = (await usrRes.json()) as {
        perModel: Array<{
          action: string;
          model: string | null;
          events: number;
          errors: number;
        }>;
      };
      assert.equal(usrBody.perModel.length, 4);
    }

    // 5. Retired admin endpoints (including live-sessions) return 404
    {
      const { ctx } = createExecCtx();
      const signupRes = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/signup-settings",
          { method: "GET", headers: adminHeaders },
        ),
        env,
        ctx,
      );
      assert.equal(signupRes.status, 200);

      for (const retiredPath of [
        "admins",
        "quota",
        "notes",
        "config",
        "ai-gateway/logs",
        "live-sessions",
      ]) {
        const retiredRes = await worker.fetch(
          new Request(
            `https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/${retiredPath}`,
            { method: "GET", headers: adminHeaders },
          ),
          env,
          ctx,
        );
        assert.equal(retiredRes.status, 404);
      }
    }
  });

  it("excludes banned users from /overview approvedUsers and /list-users?filter=approved while preserving approval on unban", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const adminId = "admin-ban-test";
    const adminToken = "tok_admin_ban_test_123456";
    seedUserAndSession(sqlite, {
      userId: adminId,
      email: "admin@vedgupta.in",
      name: "Admin",
      role: "admin",
      isApproved: true,
      isBanned: false,
      token: adminToken,
      sessionId: "sess-admin-ban-test",
    });

    const licensedUserId = "user-licensed-1";
    seedUserAndSession(sqlite, {
      userId: licensedUserId,
      email: "licensed@example.com",
      name: "Licensed User",
      role: "user",
      isApproved: true,
      isBanned: false,
      token: "tok_licensed_user_1",
      sessionId: "sess-licensed-1",
    });

    const nullBannedUserId = "user-licensed-null-ban";
    seedUserAndSession(sqlite, {
      userId: nullBannedUserId,
      email: "licensed-null-ban@example.com",
      name: "Licensed Null Ban User",
      role: "user",
      isApproved: true,
      isBanned: false,
    });
    sqlite
      .prepare("UPDATE user SET isBanned = NULL WHERE id = ?")
      .run(nullBannedUserId);

    const pendingUserId = "user-pending-ban-test";
    seedUserAndSession(sqlite, {
      userId: pendingUserId,
      email: "pending-ban@example.com",
      name: "Pending User",
      role: "user",
      isApproved: false,
      isBanned: false,
    });

    const env = createTestEnv(d1);
    const adminHeaders = {
      Origin: "https://admin.copilot.vedgupta.in",
      "X-Requested-With": "RIC-Admin",
      Authorization: `Bearer ${adminToken}`,
    };

    const fetchOverview = async () => {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/overview",
          { method: "GET", headers: adminHeaders },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      return (await res.json()) as {
        stats: {
          totalUsers: number;
          approvedUsers: number;
          pendingApproval: number;
          bannedUsers: number;
        };
      };
    };

    const fetchListUsers = async (
      filter: "approved" | "banned" | "pending",
    ) => {
      const { ctx } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          `https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/list-users?filter=${filter}`,
          { method: "GET", headers: adminHeaders },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      return (await res.json()) as {
        users: Array<{ id: string; isApproved: boolean; isBanned: boolean }>;
        total: number;
      };
    };

    // 1. Baseline: approved users with isBanned = 0 or NULL are counted and listed as approved
    {
      const overview = await fetchOverview();
      assert.equal(overview.stats.totalUsers, 4);
      assert.equal(overview.stats.approvedUsers, 3);
      assert.equal(overview.stats.pendingApproval, 1);
      assert.equal(overview.stats.bannedUsers, 0);
      assert.equal(
        overview.stats.approvedUsers +
          overview.stats.pendingApproval +
          overview.stats.bannedUsers,
        overview.stats.totalUsers,
      );

      const approved = await fetchListUsers("approved");
      assert.equal(approved.total, 3);
      assert.deepEqual(
        approved.users.map((u) => u.id).sort(),
        [adminId, licensedUserId, nullBannedUserId].sort(),
      );
    }

    // 2. Ban an approved user: excluded from approved counts/filter, included in banned with isApproved preserved
    {
      const { ctx } = createExecCtx();
      const banRes = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/update-user",
          {
            method: "POST",
            headers: {
              ...adminHeaders,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              userId: licensedUserId,
              isBanned: true,
              banReason: "Policy violation",
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(banRes.status, 200);

      const overview = await fetchOverview();
      assert.equal(overview.stats.totalUsers, 4);
      assert.equal(overview.stats.approvedUsers, 2);
      assert.equal(overview.stats.pendingApproval, 1);
      assert.equal(overview.stats.bannedUsers, 1);
      assert.equal(
        overview.stats.approvedUsers +
          overview.stats.pendingApproval +
          overview.stats.bannedUsers,
        overview.stats.totalUsers,
      );

      const approved = await fetchListUsers("approved");
      assert.equal(approved.total, 2);
      assert.deepEqual(
        approved.users.map((u) => u.id).sort(),
        [adminId, nullBannedUserId].sort(),
      );

      const banned = await fetchListUsers("banned");
      assert.equal(banned.total, 1);
      assert.equal(banned.users[0].id, licensedUserId);
      assert.equal(banned.users[0].isBanned, true);
      assert.equal(banned.users[0].isApproved, true);

      const pending = await fetchListUsers("pending");
      assert.equal(pending.total, 1);
      assert.equal(pending.users[0].id, pendingUserId);
    }

    // 3. Unban the user: automatically restored to approved counts and filter without manual re-approval
    {
      const { ctx } = createExecCtx();
      const unbanRes = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/update-user",
          {
            method: "POST",
            headers: {
              ...adminHeaders,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              userId: licensedUserId,
              isBanned: false,
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(unbanRes.status, 200);

      const overview = await fetchOverview();
      assert.equal(overview.stats.totalUsers, 4);
      assert.equal(overview.stats.approvedUsers, 3);
      assert.equal(overview.stats.pendingApproval, 1);
      assert.equal(overview.stats.bannedUsers, 0);
      assert.equal(
        overview.stats.approvedUsers +
          overview.stats.pendingApproval +
          overview.stats.bannedUsers,
        overview.stats.totalUsers,
      );

      const approved = await fetchListUsers("approved");
      assert.equal(approved.total, 3);
      assert.deepEqual(
        approved.users.map((u) => u.id).sort(),
        [adminId, licensedUserId, nullBannedUserId].sort(),
      );

      const banned = await fetchListUsers("banned");
      assert.equal(banned.total, 0);
      assert.deepEqual(banned.users, []);
    }
  });

  it("exposes only major actions in constants and drops legacy UI events + 404 probes without D1 writes", async () => {
    assert.deepEqual([...CLIENT_TRACKED_ACTIONS], ["terms_accepted"]);
    assert.deepEqual(
      [...IMPORTANT_EVENT_ACTIONS],
      ["terms_accepted", "completion", "stt_session", "ask_mic"],
    );

    const { sqlite, d1 } = createSqliteD1();
    const userId = "user-events-1";
    const token = "tok_events_123456";
    seedUserAndSession(sqlite, {
      userId,
      email: "events@example.com",
      name: "Events User",
      role: "user",
      isApproved: true,
      token,
      sessionId: "sess-events-1",
    });
    const env = createTestEnv(d1);
    const headers = {
      Origin: "https://copilot.vedgupta.in",
      "X-Requested-With": "RIC-Desktop",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    // Legacy noisy UI event -> 200 dropped, 0 usage_event rows
    {
      const { ctx, flush } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/events/track",
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              action: "mode_switched",
              metadata: { mode: "summarizer" },
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { ok: boolean; dropped?: boolean };
      assert.equal(body.ok, true);
      assert.equal(body.dropped, true);
      await flush();
    }

    // Major compliance event -> 200 persisted
    {
      const { ctx, flush } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/events/track",
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              action: "terms_accepted",
              metadata: { termsVersion: "2026-04-20" },
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 200);
      await flush();
    }

    const usageRows = sqlite
      .prepare(`SELECT action FROM usage_event`)
      .all() as Array<{ action: string }>;
    assert.deepEqual(
      usageRows.map((r) => r.action),
      ["terms_accepted"],
    );

    // Unknown /api/* 404 probe without CSRF header -> 404 with edge cache
    {
      const { ctx, flush } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/wp-admin/probe",
          {
            method: "GET",
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("Cache-Control"), "public, max-age=3600");
      await flush();
    }

    // Legacy discontinued route without CSRF header -> 403
    {
      const { ctx, flush } = createExecCtx();
      const res = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/support/messages",
          {
            method: "GET",
          },
        ),
        env,
        ctx,
      );
      assert.equal(res.status, 403);
      await flush();
    }
  });

  it("returns healthy with mode byok_local on /api/health without server keys", async () => {
    const { d1 } = createSqliteD1();
    const env = createTestEnv(d1);
    const { ctx } = createExecCtx();

    const res = await worker.fetch(
      new Request("https://realtime-worker-api-prod.vedgupta.in/api/health", {
        method: "GET",
        headers: {
          Origin: "https://copilot.vedgupta.in",
          "X-Requested-With": "RIC-Desktop",
        },
      }),
      env,
      ctx,
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      status: string;
      mode: string;
      checks: { database: { ok: boolean } };
    };
    assert.equal(body.status, "healthy");
    assert.equal(body.mode, "byok_local");
    assert.deepEqual(body.checks, { database: { ok: true } });
  });

  it("excludes expired sessions from /list-sessions (with and without q) and /get-user to match /overview", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const adminToken = "tok_admin_sess_filter_123456";
    seedUserAndSession(sqlite, {
      userId: "admin-sess-filter",
      email: "admin@vedgupta.in",
      name: "Admin",
      role: "admin",
      isApproved: true,
      token: adminToken,
      sessionId: "sess-admin-active",
    });

    seedUserAndSession(sqlite, {
      userId: "user-sess-mixed",
      email: "mixed@example.com",
      name: "Mixed Session User",
      role: "user",
      isApproved: true,
      token: "tok_mixed_active_1",
      sessionId: "sess-mixed-active",
    });

    seedUserAndSession(sqlite, {
      userId: "user-sess-expired-only",
      email: "expiredonly@example.com",
      name: "Expired Only User",
      role: "user",
      isApproved: true,
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const insertExpired = sqlite.prepare(
      `INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    insertExpired.run(
      "sess-mixed-expired-1",
      nowSec - 3600,
      "tok_mixed_expired_1",
      nowSec - 7200,
      nowSec - 7200,
      "user-sess-mixed",
    );
    insertExpired.run(
      "sess-mixed-expired-2",
      nowSec - 60,
      "tok_mixed_expired_2",
      nowSec - 120,
      nowSec - 120,
      "user-sess-mixed",
    );
    insertExpired.run(
      "sess-expired-only",
      nowSec - 300,
      "tok_expired_only_1",
      nowSec - 600,
      nowSec - 600,
      "user-sess-expired-only",
    );

    const env = createTestEnv(d1);
    const adminHeaders = {
      Origin: "https://admin.copilot.vedgupta.in",
      "X-Requested-With": "RIC-Admin",
      Authorization: `Bearer ${adminToken}`,
    };

    // 1. /overview activeSessions counts only non-expired sessions
    const { ctx: overviewCtx } = createExecCtx();
    const overviewRes = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/overview",
        { method: "GET", headers: adminHeaders },
      ),
      env,
      overviewCtx,
    );
    assert.equal(overviewRes.status, 200);
    const overviewBody = (await overviewRes.json()) as {
      stats: { activeSessions: number };
    };
    assert.equal(overviewBody.stats.activeSessions, 2);

    // 2. /list-sessions without q excludes expired rows and matches /overview
    const { ctx: listAllCtx } = createExecCtx();
    const listAllRes = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/list-sessions",
        { method: "GET", headers: adminHeaders },
      ),
      env,
      listAllCtx,
    );
    assert.equal(listAllRes.status, 200);
    const listAllBody = (await listAllRes.json()) as {
      sessions: Array<{ id: string }>;
      total: number;
    };
    assert.equal(listAllBody.total, overviewBody.stats.activeSessions);
    assert.deepEqual(listAllBody.sessions.map((s) => s.id).sort(), [
      "sess-admin-active",
      "sess-mixed-active",
    ]);

    // 3. /list-sessions with q matching user with mixed sessions returns only active session
    const { ctx: listMixedCtx } = createExecCtx();
    const listMixedRes = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/list-sessions?q=mixed@example.com",
        { method: "GET", headers: adminHeaders },
      ),
      env,
      listMixedCtx,
    );
    assert.equal(listMixedRes.status, 200);
    const listMixedBody = (await listMixedRes.json()) as {
      sessions: Array<{ id: string }>;
      total: number;
    };
    assert.equal(listMixedBody.total, 1);
    assert.deepEqual(
      listMixedBody.sessions.map((s) => s.id),
      ["sess-mixed-active"],
    );

    // 4. /list-sessions with q matching user with only expired sessions returns empty list
    const { ctx: listExpiredCtx } = createExecCtx();
    const listExpiredRes = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/list-sessions?q=expiredonly@example.com",
        { method: "GET", headers: adminHeaders },
      ),
      env,
      listExpiredCtx,
    );
    assert.equal(listExpiredRes.status, 200);
    const listExpiredBody = (await listExpiredRes.json()) as {
      sessions: Array<{ id: string }>;
      total: number;
    };
    assert.equal(listExpiredBody.total, 0);
    assert.deepEqual(listExpiredBody.sessions, []);

    // 5. /get-user excludes expired sessions for both mixed and expired-only users
    const { ctx: getMixedCtx } = createExecCtx();
    const getMixedRes = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/get-user?userId=user-sess-mixed",
        { method: "GET", headers: adminHeaders },
      ),
      env,
      getMixedCtx,
    );
    assert.equal(getMixedRes.status, 200);
    const getMixedBody = (await getMixedRes.json()) as {
      sessions: Array<{ id: string }>;
    };
    assert.deepEqual(
      getMixedBody.sessions.map((s) => s.id),
      ["sess-mixed-active"],
    );

    const { ctx: getExpiredCtx } = createExecCtx();
    const getExpiredRes = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/get-user?userId=user-sess-expired-only",
        { method: "GET", headers: adminHeaders },
      ),
      env,
      getExpiredCtx,
    );
    assert.equal(getExpiredRes.status, 200);
    const getExpiredBody = (await getExpiredRes.json()) as {
      sessions: Array<{ id: string }>;
    };
    assert.deepEqual(getExpiredBody.sessions, []);
  });
});

describe("SSO auto_approve_signups end-to-end", () => {
  function makeJwt(claims: Record<string, unknown>): string {
    const header = Buffer.from('{"alg":"none"}').toString("base64url");
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return `${header}.${payload}.sig`;
  }

  function extractCookieHeader(headers: Headers): string {
    const setCookies =
      typeof headers.getSetCookie === "function"
        ? headers.getSetCookie()
        : [headers.get("set-cookie")].filter((v): v is string => Boolean(v));
    return setCookies.map((c) => c.split(";")[0]).join("; ");
  }

  async function runSsoLogin(
    d1: D1Database,
    opts: { code: string; sub: string; email: string; name: string },
  ) {
    const { ctx, flush } = createExecCtx();
    const env = createTestEnv(d1, {
      SSO_SERVICE: {
        fetch: async (req: Request) => {
          const url = new URL(req.url);
          if (url.pathname === "/api/auth/oauth2/token") {
            return new Response(
              JSON.stringify({
                access_token: `access_${opts.code}`,
                id_token: makeJwt({
                  sub: opts.sub,
                  email: opts.email,
                  name: opts.name,
                  email_verified: true,
                  iss: "https://sso.vedgupta.in",
                  aud: "realtime-interview-copilot-app",
                  exp: Math.floor(Date.now() / 1000) + 3600,
                }),
                expires_in: 3600,
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            );
          }
          return new Response("Not found", { status: 404 });
        },
      } as unknown as Fetcher,
    });

    const desktopState = `desktop_state_${opts.code}_1234567890`;
    const codeVerifier = `pkce_verifier_${opts.code}_${"x".repeat(32)}`;
    const codeChallenge = createHash("sha256")
      .update(codeVerifier)
      .digest("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    const startParams = new URLSearchParams({
      state: desktopState,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    });
    const startRes = await worker.fetch(
      new Request(
        `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?${startParams.toString()}`,
      ),
      env,
      ctx,
    );
    assert.equal(startRes.status, 302);
    const location = startRes.headers.get("Location");
    assert.ok(location, "Expected Location header in redirect response");
    const authUrl = new URL(location);
    const state = authUrl.searchParams.get("state");
    const redirectUri = authUrl.searchParams.get("redirect_uri");
    assert.ok(state, "Expected OAuth state in redirect URL");
    assert.ok(redirectUri, "Expected OAuth redirect_uri in redirect URL");

    const stateCookie = extractCookieHeader(startRes.headers);
    assert.ok(
      stateCookie,
      "Expected OAuth state Set-Cookie header from start endpoint",
    );

    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set("code", opts.code);
    callbackUrl.searchParams.set("state", state);

    const callbackRes = await worker.fetch(
      new Request(callbackUrl.toString(), {
        headers: { Cookie: stateCookie },
      }),
      env,
      ctx,
    );
    await flush();
    return {
      env,
      callbackRes,
      cookie: extractCookieHeader(callbackRes.headers),
      desktopState,
      codeVerifier,
    };
  }

  it("auto-approves new and existing non-banned users when enabled, skips banned users, and keeps new users pending when disabled", async () => {
    const { sqlite, d1 } = createSqliteD1();
    const nowSec = Math.floor(Date.now() / 1000);

    sqlite
      .prepare(
        `INSERT INTO admin_config (key, value, updatedAt) VALUES ('auto_approve_signups', 'true', ?)`,
      )
      .run(nowSec);

    seedUserAndSession(sqlite, {
      userId: "user_pending_existing",
      email: "pending@example.com",
      name: "Pending User",
      role: "user",
      isApproved: false,
      isBanned: false,
    });
    seedUserAndSession(sqlite, {
      userId: "user_banned_existing",
      email: "banned@example.com",
      name: "Banned User",
      role: "user",
      isApproved: false,
      isBanned: true,
    });

    // 1. New user with auto_approve_signups = true -> persisted isApproved = 1 and complete page shows Authenticated
    {
      const { env, callbackRes, cookie, desktopState, codeVerifier } =
        await runSsoLogin(d1, {
          code: "code_new_1",
          sub: "sub_new_1",
          email: "new@example.com",
          name: "New User",
        });
      assert.equal(callbackRes.status, 302);
      assert.equal(
        callbackRes.headers.get("Location"),
        `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/complete?state=${encodeURIComponent(desktopState)}`,
      );

      const row = sqlite
        .prepare(`SELECT isApproved FROM user WHERE email = ?`)
        .get("new@example.com") as { isApproved: number } | undefined;
      assert.equal(row?.isApproved, 1);

      const { ctx } = createExecCtx();
      const completeRes = await worker.fetch(
        new Request(
          `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/complete?state=${encodeURIComponent(desktopState)}`,
          { headers: { Cookie: cookie } },
        ),
        env,
        ctx,
      );
      assert.equal(completeRes.status, 200);
      assert.equal(completeRes.headers.get("X-Frame-Options"), "DENY");
      assert.equal(
        completeRes.headers.get("Content-Security-Policy"),
        "frame-ancestors 'none'",
      );
      const html = await completeRes.text();
      assert.ok(html.includes("Signed in to Realtime Interview Copilot"));
      assert.ok(!html.includes("Account Pending Approval"));
      assert.ok(html.includes(`&state=${encodeURIComponent(desktopState)}`));

      const ticketMatch = html.match(/var rawTicket = "([^"]+)"/);
      assert.ok(ticketMatch?.[1], "Expected ticket in complete HTML");

      // Bound exchange with valid code_verifier + state succeeds
      const validExchangeRes = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
          {
            method: "POST",
            headers: {
              Origin: "null",
              "Content-Type": "application/json",
              "X-Requested-With": "RIC-Desktop",
            },
            body: JSON.stringify({
              ticket: ticketMatch[1],
              code_verifier: codeVerifier,
              state: desktopState,
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(validExchangeRes.status, 200);
      const exchangeBody = (await validExchangeRes.json()) as {
        token: string;
        userId: string;
      };
      assert.ok(exchangeBody.token);
      assert.ok(exchangeBody.userId);

      // Replaying the same ticket is rejected
      const replayExchangeRes = await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/exchange",
          {
            method: "POST",
            headers: {
              Origin: "null",
              "Content-Type": "application/json",
              "X-Requested-With": "RIC-Desktop",
            },
            body: JSON.stringify({
              ticket: ticketMatch[1],
              code_verifier: codeVerifier,
              state: desktopState,
            }),
          },
        ),
        env,
        ctx,
      );
      assert.equal(replayExchangeRes.status, 401);
    }

    // 2. Existing unapproved non-banned user with auto_approve_signups = true -> updated to isApproved = 1
    {
      const { callbackRes } = await runSsoLogin(d1, {
        code: "code_pending_1",
        sub: "sub_pending_1",
        email: "pending@example.com",
        name: "Pending User",
      });
      assert.equal(callbackRes.status, 302);
      const row = sqlite
        .prepare(`SELECT isApproved FROM user WHERE email = ?`)
        .get("pending@example.com") as { isApproved: number } | undefined;
      assert.equal(row?.isApproved, 1);
    }

    // 3. Existing banned user with auto_approve_signups = true -> stays isApproved = 0 and redirects with access_denied
    {
      const { callbackRes } = await runSsoLogin(d1, {
        code: "code_banned_1",
        sub: "sub_banned_1",
        email: "banned@example.com",
        name: "Banned User",
      });
      assert.equal(callbackRes.status, 302);
      const location = callbackRes.headers.get("Location") ?? "";
      assert.ok(location.includes("error=access_denied"));
      const row = sqlite
        .prepare(`SELECT isApproved FROM user WHERE email = ?`)
        .get("banned@example.com") as { isApproved: number } | undefined;
      assert.equal(row?.isApproved, 0);
    }

    // 4. New user with auto_approve_signups = false -> created with isApproved = 0
    sqlite
      .prepare(
        `UPDATE admin_config SET value = 'false', updatedAt = ? WHERE key = 'auto_approve_signups'`,
      )
      .run(nowSec);
    {
      const { callbackRes } = await runSsoLogin(d1, {
        code: "code_off_1",
        sub: "sub_off_1",
        email: "manual@example.com",
        name: "Manual User",
      });
      assert.equal(callbackRes.status, 302);
      const row = sqlite
        .prepare(`SELECT isApproved FROM user WHERE email = ?`)
        .get("manual@example.com") as { isApproved: number } | undefined;
      assert.equal(row?.isApproved, 0);
    }
  });
});

describe("POST /api/auth/self-hosted-admin/announcements/reset", () => {
  it("rotates announcement ID, clears dismissals, and re-surfaces announcement to users who already dismissed it", async () => {
    const { sqlite, d1 } = createSqliteD1();
    sqlite.exec(`
      CREATE TABLE app_announcement (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'banner',
        severity TEXT NOT NULL DEFAULT 'info',
        title TEXT,
        body TEXT NOT NULL,
        ctaLabel TEXT,
        ctaUrl TEXT,
        audience TEXT NOT NULL DEFAULT 'all',
        targetUserIds TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        dismissable INTEGER NOT NULL DEFAULT 1,
        belowAppVersion TEXT,
        targetPlatform TEXT,
        startsAt INTEGER,
        expiresAt INTEGER,
        createdBy TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL
      );
      CREATE TABLE app_announcement_dismissal (
        announcementId TEXT NOT NULL REFERENCES app_announcement(id) ON DELETE CASCADE,
        userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
        dismissedAt INTEGER NOT NULL,
        PRIMARY KEY (announcementId, userId)
      );
    `);

    const adminToken = "tok_admin_reset_1";
    seedUserAndSession(sqlite, {
      userId: "admin_reset_1",
      email: "admin@vedgupta.in",
      name: "Admin",
      role: "admin",
      isApproved: true,
      token: adminToken,
      sessionId: "sess_admin_reset_1",
    });
    const userToken = "tok_user_reset_1";
    seedUserAndSession(sqlite, {
      userId: "user_reset_1",
      email: "candidate@example.com",
      name: "Candidate",
      role: "user",
      isApproved: true,
      token: userToken,
      sessionId: "sess_user_reset_1",
    });

    const env = createTestEnv(d1);
    const adminHeaders = {
      Origin: "https://admin.copilot.vedgupta.in",
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    };
    const userHeaders = {
      Origin: "https://copilot.vedgupta.in",
      "X-Requested-With": "RIC-Desktop",
      Authorization: `Bearer ${userToken}`,
    };

    // 1. Create announcement
    const { ctx: c1, flush: f1 } = createExecCtx();
    const createRes = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/announcements/create",
        {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            kind: "banner",
            severity: "info",
            title: "Star us",
            body: "Go star the repo.",
            audience: "all",
            dismissable: true,
          }),
        },
      ),
      env,
      c1,
    );
    await f1();
    assert.equal(createRes.status, 200);
    const { id: originalId } = (await createRes.json()) as { id: string };

    // 2. User dismisses it -> no longer appears in /api/announcements/active
    const { ctx: c2, flush: f2 } = createExecCtx();
    const dismissRes = await worker.fetch(
      new Request(
        `https://realtime-worker-api-prod.vedgupta.in/api/announcements/${originalId}/dismiss`,
        { method: "POST", headers: userHeaders },
      ),
      env,
      c2,
    );
    await f2();
    assert.equal(dismissRes.status, 200);

    const { ctx: c3 } = createExecCtx();
    const activeBeforeReset = (await (
      await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/announcements/active",
          { headers: userHeaders },
        ),
        env,
        c3,
      )
    ).json()) as { announcements: Array<{ id: string }> };
    assert.equal(activeBeforeReset.announcements.length, 0);

    // 3. Admin resets the announcement -> ID rotates and dismissals clear
    const { ctx: c4, flush: f4 } = createExecCtx();
    const resetRes = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/announcements/reset",
        {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ id: originalId }),
        },
      ),
      env,
      c4,
    );
    await f4();
    assert.equal(resetRes.status, 200);
    const resetBody = (await resetRes.json()) as {
      ok: boolean;
      id: string;
      previousId: string;
      clearedDismissals: number;
    };
    assert.equal(resetBody.ok, true);
    assert.equal(resetBody.previousId, originalId);
    assert.notEqual(resetBody.id, originalId);
    assert.equal(resetBody.clearedDismissals, 1);

    // 4. User immediately sees the announcement again with the new ID
    const { ctx: c5 } = createExecCtx();
    const activeAfterReset = (await (
      await worker.fetch(
        new Request(
          "https://realtime-worker-api-prod.vedgupta.in/api/announcements/active",
          { headers: userHeaders },
        ),
        env,
        c5,
      )
    ).json()) as { announcements: Array<{ id: string; title: string }> };
    assert.equal(activeAfterReset.announcements.length, 1);
    assert.equal(activeAfterReset.announcements[0].id, resetBody.id);
    assert.equal(activeAfterReset.announcements[0].title, "Star us");
  });
});

describe("POST /api/auth/update-user privileged field mass-assignment protection", () => {
  it("blocks pending self-approval/admin escalation and banned self-unban while preserving legitimate profile updates and admin controls", async () => {
    const { sqlite, d1 } = createSqliteD1();
    sqlite.exec(`
      CREATE TABLE saved_note (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        tag TEXT NOT NULL DEFAULT 'Copilot',
        createdAt INTEGER NOT NULL
      );
    `);

    const baseUrl = "https://realtime-worker-api-prod.vedgupta.in";
    const env = createTestEnv(d1);

    seedUserAndSession(sqlite, {
      userId: "pending-user-1",
      email: "pending-user-1@example.com",
      name: "Pending User",
      role: "user",
      isApproved: false,
      isBanned: false,
      token: "token-pending-1",
      sessionId: "sess-pending-1",
    });

    seedUserAndSession(sqlite, {
      userId: "banned-user-1",
      email: "banned-user-1@example.com",
      name: "Banned User",
      role: "user",
      isApproved: true,
      isBanned: true,
      banReason: "Terms violation",
      token: "token-banned-1",
      sessionId: "sess-banned-1",
    });

    seedUserAndSession(sqlite, {
      userId: "approved-user-1",
      email: "approved-user-1@example.com",
      name: "Approved User",
      role: "user",
      isApproved: true,
      isBanned: false,
      token: "token-approved-1",
      sessionId: "sess-approved-1",
    });

    seedUserAndSession(sqlite, {
      userId: "admin-user-1",
      email: "admin@vedgupta.in",
      name: "Admin User",
      role: "admin",
      isApproved: true,
      isBanned: false,
      token: "token-admin-1",
      sessionId: "sess-admin-1",
    });

    // 1. Pending user attempts self-approval and admin escalation
    const { ctx: c1, flush: f1 } = createExecCtx();
    const pendingUpdateRes = await worker.fetch(
      new Request(`${baseUrl}/api/auth/update-user`, {
        method: "POST",
        headers: {
          Authorization: "Bearer token-pending-1",
          Origin: "https://copilot.vedgupta.in",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Pending User",
          isApproved: true,
          role: "admin",
        }),
      }),
      env,
      c1,
    );
    await f1();
    assert.equal(pendingUpdateRes.status, 400);

    const pendingRow = sqlite
      .prepare(`SELECT isApproved, role FROM user WHERE id = ?`)
      .get("pending-user-1") as
      | { isApproved: number; role: string }
      | undefined;
    assert.equal(pendingRow?.isApproved, 0);
    assert.equal(pendingRow?.role, "user");

    const { ctx: c2 } = createExecCtx();
    const pendingNotesRes = await worker.fetch(
      new Request(`${baseUrl}/api/notes`, {
        headers: {
          Authorization: "Bearer token-pending-1",
          Origin: "https://copilot.vedgupta.in",
        },
      }),
      env,
      c2,
    );
    assert.equal(pendingNotesRes.status, 403);
    const pendingNotesBody = (await pendingNotesRes.json()) as {
      code?: string;
    };
    assert.equal(pendingNotesBody.code, "PENDING_APPROVAL");

    // 2. Banned user attempts self-unban
    const { ctx: c3, flush: f3 } = createExecCtx();
    const bannedUpdateRes = await worker.fetch(
      new Request(`${baseUrl}/api/auth/update-user`, {
        method: "POST",
        headers: {
          Authorization: "Bearer token-banned-1",
          Origin: "https://copilot.vedgupta.in",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Banned User",
          isBanned: false,
          banReason: "",
        }),
      }),
      env,
      c3,
    );
    await f3();
    assert.equal(bannedUpdateRes.status, 400);

    const bannedRow = sqlite
      .prepare(`SELECT isBanned, banReason FROM user WHERE id = ?`)
      .get("banned-user-1") as
      | { isBanned: number; banReason: string | null }
      | undefined;
    assert.equal(bannedRow?.isBanned, 1);
    assert.equal(bannedRow?.banReason, "Terms violation");

    const { ctx: c4 } = createExecCtx();
    const bannedNotesRes = await worker.fetch(
      new Request(`${baseUrl}/api/notes`, {
        headers: {
          Authorization: "Bearer token-banned-1",
          Origin: "https://copilot.vedgupta.in",
        },
      }),
      env,
      c4,
    );
    assert.equal(bannedNotesRes.status, 403);
    const bannedNotesBody = (await bannedNotesRes.json()) as { code?: string };
    assert.equal(bannedNotesBody.code, "BANNED_USER");

    // 3. Legitimate non-privileged profile update still works
    const { ctx: c5, flush: f5 } = createExecCtx();
    const legitUpdateRes = await worker.fetch(
      new Request(`${baseUrl}/api/auth/update-user`, {
        method: "POST",
        headers: {
          Authorization: "Bearer token-approved-1",
          Origin: "https://copilot.vedgupta.in",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Renamed Approved User" }),
      }),
      env,
      c5,
    );
    await f5();
    assert.equal(legitUpdateRes.status, 200);
    const approvedRow = sqlite
      .prepare(`SELECT name, role, isApproved, isBanned FROM user WHERE id = ?`)
      .get("approved-user-1") as
      | { name: string; role: string; isApproved: number; isBanned: number }
      | undefined;
    assert.equal(approvedRow?.name, "Renamed Approved User");
    assert.equal(approvedRow?.role, "user");
    assert.equal(approvedRow?.isApproved, 1);
    assert.equal(approvedRow?.isBanned, 0);

    // 4. Admin can still approve pending user via /api/auth/self-hosted-admin/update-user
    const { ctx: c6, flush: f6 } = createExecCtx();
    const adminApproveRes = await worker.fetch(
      new Request(`${baseUrl}/api/auth/self-hosted-admin/update-user`, {
        method: "POST",
        headers: {
          Authorization: "Bearer token-admin-1",
          Origin: "https://admin.copilot.vedgupta.in",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ userId: "pending-user-1", isApproved: true }),
      }),
      env,
      c6,
    );
    await f6();
    assert.equal(adminApproveRes.status, 200);

    const approvedPendingRow = sqlite
      .prepare(`SELECT isApproved FROM user WHERE id = ?`)
      .get("pending-user-1") as { isApproved: number } | undefined;
    assert.equal(approvedPendingRow?.isApproved, 1);
  });
});

describe("GET /api/announcements/active", () => {
  it("excludes dismissed rows per user in a single joined query using app_announcement_status_created_idx without temp sort", async () => {
    const { sqlite, d1 } = createSqliteD1();
    sqlite.exec(`
      CREATE TABLE app_announcement (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'banner',
        severity TEXT NOT NULL DEFAULT 'info',
        title TEXT,
        body TEXT NOT NULL,
        ctaLabel TEXT,
        ctaUrl TEXT,
        audience TEXT NOT NULL DEFAULT 'all',
        targetUserIds TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        dismissable INTEGER NOT NULL DEFAULT 1,
        belowAppVersion TEXT,
        targetPlatform TEXT,
        startsAt INTEGER,
        expiresAt INTEGER,
        createdBy TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL
      );
      CREATE INDEX app_announcement_status_idx ON app_announcement (status);
      CREATE INDEX app_announcement_status_created_idx ON app_announcement (status, createdAt);
      CREATE INDEX app_announcement_kind_idx ON app_announcement (kind);
      CREATE INDEX app_announcement_audience_idx ON app_announcement (audience);
      CREATE INDEX app_announcement_window_idx ON app_announcement (startsAt, expiresAt);
      CREATE TABLE app_announcement_dismissal (
        announcementId TEXT NOT NULL REFERENCES app_announcement(id) ON DELETE CASCADE,
        userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
        dismissedAt INTEGER NOT NULL,
        PRIMARY KEY (announcementId, userId)
      );
      CREATE INDEX app_announcement_dismissal_user_idx ON app_announcement_dismissal (userId);
    `);

    const userAToken = "tok_ann_user_a";
    seedUserAndSession(sqlite, {
      userId: "user_ann_a",
      email: "usera@example.com",
      name: "User A",
      role: "user",
      isApproved: true,
      token: userAToken,
      sessionId: "sess_ann_a",
    });
    const userBToken = "tok_ann_user_b";
    seedUserAndSession(sqlite, {
      userId: "user_ann_b",
      email: "userb@example.com",
      name: "User B",
      role: "user",
      isApproved: true,
      token: userBToken,
      sessionId: "sess_ann_b",
    });

    const nowSec = Math.floor(Date.now() / 1000);
    sqlite
      .prepare(
        `INSERT INTO app_announcement
          (id, kind, severity, title, body, audience, status, dismissable, createdBy, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "ann_banner_1",
        "banner",
        "info",
        "Banner 1",
        "First banner body",
        "all",
        "active",
        1,
        "admin_secret_id",
        nowSec - 120,
        nowSec - 120,
      );
    sqlite
      .prepare(
        `INSERT INTO app_announcement
          (id, kind, severity, title, body, audience, status, dismissable, createdBy, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "ann_popup_2",
        "popup",
        "announcement",
        "Popup 2",
        "Second popup body",
        "all",
        "active",
        1,
        "admin_secret_id",
        nowSec - 60,
        nowSec - 60,
      );
    // User A dismisses ann_banner_1; User B does not.
    sqlite
      .prepare(
        `INSERT INTO app_announcement_dismissal (announcementId, userId, dismissedAt)
         VALUES (?, ?, ?)`,
      )
      .run("ann_banner_1", "user_ann_a", nowSec - 10);

    // Wrap d1.prepare to capture prepared SQL statements and bound arguments.
    const capturedQueries: Array<{ sql: string; args: unknown[] }> = [];
    const origPrepare = d1.prepare.bind(d1);
    const instrumentedD1 = {
      ...d1,
      prepare(sqlStr: string) {
        const stmt = origPrepare(sqlStr);
        const origBind = stmt.bind.bind(stmt);
        return {
          ...stmt,
          bind(...args: unknown[]) {
            capturedQueries.push({ sql: sqlStr, args });
            return origBind(...args);
          },
        };
      },
    } as unknown as D1Database;

    const env = createTestEnv(instrumentedD1);
    const userAHeaders = {
      Origin: "https://copilot.vedgupta.in",
      "X-Requested-With": "RIC-Desktop",
      Authorization: `Bearer ${userAToken}`,
    };
    const userBHeaders = {
      Origin: "https://copilot.vedgupta.in",
      "X-Requested-With": "RIC-Desktop",
      Authorization: `Bearer ${userBToken}`,
    };

    // 1. User A only sees ann_popup_2 (ann_banner_1 is dismissed for User A)
    capturedQueries.length = 0;
    const { ctx: cA } = createExecCtx();
    const resA = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/announcements/active",
        { headers: userAHeaders },
      ),
      env,
      cA,
    );
    assert.equal(resA.status, 200);
    const bodyA = (await resA.json()) as {
      announcements: Array<{ id: string; title: string; createdBy?: unknown }>;
    };
    assert.deepEqual(
      bodyA.announcements.map((a) => a.id),
      ["ann_popup_2"],
    );
    assert.equal("createdBy" in bodyA.announcements[0], false);

    // Assert exactly 1 announcement query after authentication (no second dismissal query).
    const annQueriesA = capturedQueries.filter((q) =>
      /\bapp_announcement\b|\bapp_announcement_dismissal\b/i.test(q.sql),
    );
    assert.equal(
      annQueriesA.length,
      1,
      `Expected 1 announcement query, got ${annQueriesA.length}: ${annQueriesA.map((q) => q.sql).join(" | ")}`,
    );
    assert.equal(
      annQueriesA[0].sql.includes("createdBy"),
      false,
      "Query should omit unused createdBy column",
    );

    // Verify EXPLAIN QUERY PLAN for unfiltered active announcements query.
    const planUnfiltered = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${annQueriesA[0].sql}`)
      .all(
        ...(annQueriesA[0].args.map((v) => (v === undefined ? null : v)) as (
          | string
          | number
          | bigint
          | Uint8Array
          | null
        )[]),
      ) as Array<{ detail: string }>;
    const planUnfilteredText = planUnfiltered.map((r) => r.detail).join("\n");
    assert.match(
      planUnfilteredText,
      /app_announcement_status_created_idx/,
      `Expected composite index in plan:\n${planUnfilteredText}`,
    );
    assert.doesNotMatch(
      planUnfilteredText,
      /USE TEMP B-TREE FOR ORDER BY/i,
      `Expected no temp B-tree sort in plan:\n${planUnfilteredText}`,
    );
    assert.match(
      planUnfilteredText,
      /app_announcement_dismissal USING COVERING INDEX/i,
      `Expected covering primary key index probe on app_announcement_dismissal:\n${planUnfilteredText}`,
    );

    // 2. User B still sees both announcements in createdAt DESC order
    capturedQueries.length = 0;
    const { ctx: cB } = createExecCtx();
    const resB = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/announcements/active",
        { headers: userBHeaders },
      ),
      env,
      cB,
    );
    assert.equal(resB.status, 200);
    const bodyB = (await resB.json()) as {
      announcements: Array<{ id: string }>;
    };
    assert.deepEqual(
      bodyB.announcements.map((a) => a.id),
      ["ann_popup_2", "ann_banner_1"],
    );

    // 3. With kind=banner filter, SQLite still uses app_announcement_status_created_idx without temp sort
    capturedQueries.length = 0;
    const { ctx: cKind } = createExecCtx();
    const resKind = await worker.fetch(
      new Request(
        "https://realtime-worker-api-prod.vedgupta.in/api/announcements/active?kind=banner",
        { headers: userBHeaders },
      ),
      env,
      cKind,
    );
    assert.equal(resKind.status, 200);
    const bodyKind = (await resKind.json()) as {
      announcements: Array<{ id: string }>;
    };
    assert.deepEqual(
      bodyKind.announcements.map((a) => a.id),
      ["ann_banner_1"],
    );

    const annQueriesKind = capturedQueries.filter((q) =>
      /\bapp_announcement\b|\bapp_announcement_dismissal\b/i.test(q.sql),
    );
    assert.equal(annQueriesKind.length, 1);
    const planKind = sqlite
      .prepare(`EXPLAIN QUERY PLAN ${annQueriesKind[0].sql}`)
      .all(
        ...(annQueriesKind[0].args.map((v) => (v === undefined ? null : v)) as (
          | string
          | number
          | bigint
          | Uint8Array
          | null
        )[]),
      ) as Array<{ detail: string }>;
    const planKindText = planKind.map((r) => r.detail).join("\n");
    assert.match(
      planKindText,
      /app_announcement_status_created_idx/,
      `Expected composite index in kind-filtered plan:\n${planKindText}`,
    );
    assert.doesNotMatch(
      planKindText,
      /USE TEMP B-TREE FOR ORDER BY/i,
      `Expected no temp B-tree sort in kind-filtered plan:\n${planKindText}`,
    );
    assert.match(
      planKindText,
      /app_announcement_dismissal USING COVERING INDEX/i,
      `Expected covering primary key index probe on app_announcement_dismissal in kind-filtered plan:\n${planKindText}`,
    );
  });
});
