import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { auth } from "./auth";
import type { Env } from "./env";
import worker from "./index";
import { createRecordAudit } from "./plugins/self-hosted-admin/internal/audit";

function createSqliteD1(opts?: { delayLastActiveMs?: number }) {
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
    CREATE TABLE saved_note (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      title TEXT,
      content TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );
    CREATE TABLE user_interview_context (
      userId TEXT PRIMARY KEY,
      resumeText TEXT,
      jobDescription TEXT,
      companyInfo TEXT,
      additionalContext TEXT,
      updatedAt INTEGER NOT NULL
    );
    CREATE TABLE admin_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updatedAt INTEGER NOT NULL
    );
  `);

  const maybeDelayLastActive = async (sqlStr: string) => {
    if (
      opts?.delayLastActiveMs &&
      /update\s+["`]?user["`]?\s+set\s+["`]?lastActiveAt["`]?/i.test(sqlStr)
    ) {
      await new Promise((resolve) =>
        setTimeout(resolve, opts.delayLastActiveMs),
      );
    }
  };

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
        await maybeDelayLastActive(sqlStr);
        const row = sqlite.prepare(sqlStr).get(...params) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        if (col) return (row[col] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        await maybeDelayLastActive(sqlStr);
        const results = sqlite.prepare(sqlStr).all(...params) as T[];
        return { results, success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        await maybeDelayLastActive(sqlStr);
        const rows = sqlite.prepare(sqlStr).all(...params) as Record<
          string,
          unknown
        >[];
        return rows.map((r) => Object.values(r) as unknown as T);
      },
      async run() {
        await maybeDelayLastActive(sqlStr);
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
    pending,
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

function makeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from('{"alg":"none"}').toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${header}.${payload}.sig`;
}

function createTestEnv(d1: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: d1,
    BETTER_AUTH_SECRET: "test-secret-with-at-least-thirty-two-chars!!",
    BETTER_AUTH_URL: "https://realtime-worker-api-prod.vedgupta.in",
    ADMIN_EMAILS: "admin@vedgupta.in",
    POSTHOG_API_KEY: "phc_test_key",
    POSTHOG_HOST: "https://eu.i.posthog.com",
    ...overrides,
  } as Env;
}

interface CapturedPostHogPayload {
  api_key: string;
  event: string;
  distinct_id: string;
  properties: {
    event_type: string;
    user_id: string | null;
    user_email: string | null;
    metadata: string | null;
    source: string;
  };
}

function installDelayedPostHogFetch(
  delayMs: number,
  opts?: { failWithError?: Error },
) {
  const origFetch = globalThis.fetch;
  const captured: CapturedPostHogPayload[] = [];
  let completedCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/capture/")) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (opts?.failWithError) {
        completedCalls += 1;
        throw opts.failWithError;
      }
      const payload = JSON.parse(
        String(init?.body ?? "{}"),
      ) as CapturedPostHogPayload;
      captured.push(payload);
      completedCalls += 1;
      return new Response(JSON.stringify({ status: 1 }), { status: 200 });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  return {
    captured,
    getCompletedCalls: () => completedCalls,
    restore: () => {
      globalThis.fetch = origFetch;
    },
  };
}

describe("createRecordAudit waitUntil dispatch", () => {
  it("dispatches capturePostHogAuditEvent via waitUntil without blocking when waitUntil is provided", async () => {
    const mock = installDelayedPostHogFetch(500);
    try {
      const { d1 } = createSqliteD1();
      const env = createTestEnv(d1);
      const scheduled: Promise<unknown>[] = [];
      const recordAudit = createRecordAudit(env, (p) => scheduled.push(p));

      const start = performance.now();
      await recordAudit({
        eventType: "user_approved",
        userId: "u_1",
        userEmail: "alice@example.com",
        metadata: { adminEmail: "admin@vedgupta.in" },
      });
      const elapsedMs = performance.now() - start;

      assert.ok(
        elapsedMs < 200,
        `Expected recordAudit with waitUntil to resolve in <200ms, took ${elapsedMs.toFixed(1)}ms`,
      );
      assert.equal(scheduled.length, 1);
      assert.equal(mock.getCompletedCalls(), 0);

      await Promise.all(scheduled);
      assert.equal(mock.getCompletedCalls(), 1);
      assert.equal(mock.captured.length, 1);
      assert.equal(mock.captured[0].properties.event_type, "user_approved");
      assert.equal(mock.captured[0].properties.user_id, "u_1");
      assert.equal(mock.captured[0].properties.user_email, "alice@example.com");
      assert.equal(
        mock.captured[0].properties.metadata,
        JSON.stringify({ adminEmail: "admin@vedgupta.in" }),
      );
    } finally {
      mock.restore();
    }
  });

  it("awaits capturePostHogAuditEvent directly when waitUntil is absent", async () => {
    const mock = installDelayedPostHogFetch(60);
    try {
      const { d1 } = createSqliteD1();
      const env = createTestEnv(d1);
      const recordAudit = createRecordAudit(env);

      const start = performance.now();
      await recordAudit({
        eventType: "admin_action",
        userId: "u_2",
        userEmail: "bob@example.com",
      });
      const elapsedMs = performance.now() - start;

      assert.ok(
        elapsedMs >= 50,
        `Expected fallback recordAudit without waitUntil to await fetch (>=50ms), took ${elapsedMs.toFixed(1)}ms`,
      );
      assert.equal(mock.getCompletedCalls(), 1);
      assert.equal(mock.captured[0].properties.event_type, "admin_action");
    } finally {
      mock.restore();
    }
  });

  it("swallows PostHog fetch errors cleanly inside waitUntil without unhandled rejections", async () => {
    const mock = installDelayedPostHogFetch(20, {
      failWithError: new Error("Simulated PostHog timeout"),
    });
    try {
      const { d1 } = createSqliteD1();
      const env = createTestEnv(d1);
      const scheduled: Promise<unknown>[] = [];
      const recordAudit = createRecordAudit(env, (p) => scheduled.push(p));

      await recordAudit({ eventType: "user_signed_out", userId: "u_3" });
      assert.equal(scheduled.length, 1);
      const results = await Promise.all(scheduled);
      assert.deepEqual(results, [false]);
      assert.equal(mock.getCompletedCalls(), 1);
    } finally {
      mock.restore();
    }
  });
});

describe("auth(env, ctx) & worker.fetch non-blocking PostHog audit dispatch", () => {
  it("completes adminUpdateUser (dual approval + ban) in <200ms under 500ms PostHog latency and flushes both audit events via waitUntil", async () => {
    const mock = installDelayedPostHogFetch(500);
    try {
      const { sqlite, d1 } = createSqliteD1();
      const adminToken = "tok_admin_waituntil_1";
      seedUserAndSession(sqlite, {
        userId: "admin_1",
        email: "admin@vedgupta.in",
        name: "Admin",
        role: "admin",
        isApproved: true,
        token: adminToken,
        sessionId: "sess_admin_1",
      });
      seedUserAndSession(sqlite, {
        userId: "target_1",
        email: "target@example.com",
        name: "Target User",
        role: "user",
        isApproved: false,
        isBanned: false,
        token: "tok_target_1",
        sessionId: "sess_target_1",
      });
      seedUserAndSession(sqlite, {
        userId: "target_2",
        email: "target2@example.com",
        name: "Target User 2",
        role: "user",
        isApproved: true,
        isBanned: false,
      });

      const env = createTestEnv(d1);
      const adminHeaders = {
        "Content-Type": "application/json",
        Origin: "https://admin.copilot.vedgupta.in",
        "X-Requested-With": "RIC-Admin",
        Authorization: `Bearer ${adminToken}`,
      };

      // Warm up Better Auth / Drizzle initialization on a read-only call
      {
        const { ctx } = createExecCtx();
        const warmRes = await auth(env, ctx).handler(
          new Request(
            "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/health",
            { method: "GET", headers: adminHeaders },
          ),
        );
        assert.equal(warmRes.status, 200);
      }

      // 1. adminUpdateUser triggering BOTH approval and ban changes (2 audit events)
      {
        const { ctx, pending, flush } = createExecCtx();
        const start = performance.now();
        const res = await auth(env, ctx).handler(
          new Request(
            "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/update-user",
            {
              method: "POST",
              headers: adminHeaders,
              body: JSON.stringify({
                userId: "target_1",
                isApproved: true,
                isBanned: true,
                banReason: "policy violation",
              }),
            },
          ),
        );
        const elapsedMs = performance.now() - start;

        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true });
        assert.ok(
          elapsedMs < 200,
          `Expected adminUpdateUser (2 audit events) to complete in <200ms, took ${elapsedMs.toFixed(1)}ms`,
        );
        assert.equal(
          pending.length,
          2,
          "Expected 2 audit capture promises in waitUntil",
        );
        assert.equal(
          mock.getCompletedCalls(),
          0,
          "PostHog fetch should still be in flight",
        );

        // Verify D1 writes committed synchronously before returning
        const userRow = sqlite
          .prepare(
            `SELECT isApproved, isBanned, banReason FROM user WHERE id = ?`,
          )
          .get("target_1") as {
          isApproved: number;
          isBanned: number;
          banReason: string;
        };
        assert.equal(userRow.isApproved, 1);
        assert.equal(userRow.isBanned, 1);
        assert.equal(userRow.banReason, "policy violation");
        const remainingSessions = sqlite
          .prepare(`SELECT count(*) as cnt FROM session WHERE userId = ?`)
          .get("target_1") as { cnt: number };
        assert.equal(remainingSessions.cnt, 0);

        await flush();
        assert.equal(mock.captured.length, 2);
        assert.deepEqual(
          mock.captured.map((e) => e.properties.event_type),
          ["user_approved", "user_banned"],
        );
        assert.equal(
          mock.captured[0].properties.user_email,
          "target@example.com",
        );
        assert.equal(
          mock.captured[1].properties.user_email,
          "target@example.com",
        );
      }

      // 2. adminDeleteUser via worker.fetch
      {
        const { ctx, pending, flush } = createExecCtx();
        const start = performance.now();
        const res = await worker.fetch(
          new Request(
            "https://realtime-worker-api-prod.vedgupta.in/api/auth/self-hosted-admin/delete-user",
            {
              method: "POST",
              headers: adminHeaders,
              body: JSON.stringify({ userId: "target_2" }),
            },
          ),
          env,
          ctx,
        );
        const elapsedMs = performance.now() - start;

        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true });
        assert.ok(
          elapsedMs < 200,
          `Expected adminDeleteUser to complete in <200ms, took ${elapsedMs.toFixed(1)}ms`,
        );
        assert.equal(pending.length, 1);

        const deletedRow = sqlite
          .prepare(`SELECT id FROM user WHERE id = ?`)
          .get("target_2");
        assert.equal(deletedRow, undefined);

        await flush();
        assert.equal(
          mock.captured.at(-1)?.properties.event_type,
          "user_deleted",
        );
        assert.equal(mock.captured.at(-1)?.properties.user_id, "target_2");
      }
    } finally {
      mock.restore();
    }
  });

  it("dispatches OAuth login audit + lastActiveAt, banned login, failed login, and sign-out via waitUntil without blocking responses", async () => {
    const mock = installDelayedPostHogFetch(500);
    try {
      // Delay lastActiveAt D1 update by 500ms as well to prove it runs via waitUntil
      const { sqlite, d1 } = createSqliteD1({ delayLastActiveMs: 500 });

      seedUserAndSession(sqlite, {
        userId: "banned_user_1",
        email: "banned@example.com",
        name: "Banned User",
        role: "user",
        isApproved: false,
        isBanned: true,
        banReason: "abuse",
      });

      const env = createTestEnv(d1, {
        SSO_SERVICE: {
          fetch: async (req: Request) => {
            const url = new URL(req.url);
            if (url.pathname === "/api/auth/oauth2/token") {
              const bodyText = await req.text();
              const code = new URLSearchParams(bodyText).get("code") ?? "";
              const isBannedFlow = code.includes("banned");
              return new Response(
                JSON.stringify({
                  access_token: `access_${code}`,
                  id_token: makeJwt({
                    sub: isBannedFlow ? "sub_banned_1" : "sub_active_1",
                    email: isBannedFlow
                      ? "banned@example.com"
                      : "active@example.com",
                    name: isBannedFlow ? "Banned User" : "Active User",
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

      const startOAuth = async (code: string) => {
        const { ctx } = createExecCtx();
        const startRes = await worker.fetch(
          new Request(
            `https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/start?state=desktop-state-${encodeURIComponent(code)}&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`,
          ),
          env,
          ctx,
        );
        assert.equal(startRes.status, 302);
        const setCookies =
          typeof startRes.headers.getSetCookie === "function"
            ? startRes.headers.getSetCookie()
            : [startRes.headers.get("set-cookie")].filter((v): v is string =>
                Boolean(v),
              );
        const stateCookie = setCookies.map((c) => c.split(";")[0]).join("; ");
        const locationHeader = startRes.headers.get("Location");
        assert.ok(locationHeader, "Expected Location redirect header");
        const authUrl = new URL(locationHeader);
        const redirectUri = authUrl.searchParams.get("redirect_uri");
        const state = authUrl.searchParams.get("state");
        assert.ok(redirectUri, "Expected OAuth redirect_uri query parameter");
        assert.ok(state, "Expected OAuth state query parameter");
        const callbackUrl = new URL(redirectUri);
        callbackUrl.searchParams.set("code", code);
        callbackUrl.searchParams.set("state", state);
        return { callbackUrl: callbackUrl.toString(), stateCookie };
      };

      // 1. Successful OAuth login: neither 500ms PostHog capture nor 500ms lastActiveAt D1 write blocks redirect
      let activeSessionCookie = "";
      {
        const { callbackUrl, stateCookie } = await startOAuth(
          "code_active_waituntil",
        );
        const { ctx, pending, flush } = createExecCtx();
        const start = performance.now();
        const res = await worker.fetch(
          new Request(callbackUrl, { headers: { Cookie: stateCookie } }),
          env,
          ctx,
        );
        const elapsedMs = performance.now() - start;

        assert.equal(res.status, 302);
        assert.equal(
          res.headers.get("Location"),
          "https://realtime-worker-api-prod.vedgupta.in/api/sso/desktop/complete?state=desktop-state-code_active_waituntil",
        );
        const setCookies =
          typeof res.headers.getSetCookie === "function"
            ? res.headers.getSetCookie()
            : [res.headers.get("set-cookie")].filter((v): v is string =>
                Boolean(v),
              );
        activeSessionCookie = setCookies.map((c) => c.split(";")[0]).join("; ");

        assert.ok(
          elapsedMs < 250,
          `Expected OAuth login callback to return without waiting for 500ms PostHog or 500ms lastActiveAt, took ${elapsedMs.toFixed(1)}ms`,
        );
        assert.equal(
          pending.length,
          2,
          "Expected user_signed_in audit + lastActiveAt update in waitUntil",
        );

        // lastActiveAt should not have completed yet because of the 500ms delay
        const beforeFlush = sqlite
          .prepare(`SELECT lastActiveAt FROM user WHERE email = ?`)
          .get("active@example.com") as { lastActiveAt: number | null };
        assert.equal(beforeFlush.lastActiveAt, null);

        await flush();

        // After flushing waitUntil, both lastActiveAt and PostHog capture completed
        const afterFlush = sqlite
          .prepare(`SELECT lastActiveAt FROM user WHERE email = ?`)
          .get("active@example.com") as { lastActiveAt: number | null };
        assert.ok(
          afterFlush.lastActiveAt !== null,
          "Expected lastActiveAt to be written via waitUntil",
        );
        assert.equal(
          mock.captured.at(-1)?.properties.event_type,
          "user_signed_in",
        );
        assert.equal(
          mock.captured.at(-1)?.properties.user_email,
          "active@example.com",
        );
      }

      // 2. Banned OAuth login: deletes session synchronously before redirect, schedules security_blocked via waitUntil
      {
        const { callbackUrl, stateCookie } = await startOAuth(
          "code_banned_waituntil",
        );
        const { ctx, pending, flush } = createExecCtx();
        const start = performance.now();
        const res = await worker.fetch(
          new Request(callbackUrl, { headers: { Cookie: stateCookie } }),
          env,
          ctx,
        );
        const elapsedMs = performance.now() - start;

        assert.equal(res.status, 302);
        assert.ok(
          (res.headers.get("Location") ?? "").includes("error=access_denied"),
        );
        assert.ok(
          elapsedMs < 250,
          `Expected banned OAuth login to return without waiting for 500ms PostHog, took ${elapsedMs.toFixed(1)}ms`,
        );
        assert.equal(pending.length, 1);

        // Session MUST already be deleted synchronously before redirect
        const bannedSessions = sqlite
          .prepare(`SELECT count(*) as cnt FROM session WHERE userId = ?`)
          .get("banned_user_1") as { cnt: number };
        assert.equal(bannedSessions.cnt, 0);

        await flush();
        assert.equal(
          mock.captured.at(-1)?.properties.event_type,
          "security_blocked",
        );
        assert.equal(
          mock.captured.at(-1)?.properties.user_email,
          "banned@example.com",
        );
      }

      // 3. Sign-out: returns immediately and schedules user_signed_out via waitUntil
      {
        const { ctx, pending, flush } = createExecCtx();
        const start = performance.now();
        const res = await worker.fetch(
          new Request(
            "https://realtime-worker-api-prod.vedgupta.in/api/auth/sign-out",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Origin: "https://copilot.vedgupta.in",
                "X-Requested-With": "RIC-Desktop",
                Cookie: activeSessionCookie,
              },
              body: "{}",
            },
          ),
          env,
          ctx,
        );
        const elapsedMs = performance.now() - start;

        assert.equal(res.status, 200);
        assert.ok(
          elapsedMs < 150,
          `Expected sign-out to return without waiting for 500ms PostHog, took ${elapsedMs.toFixed(1)}ms`,
        );
        assert.equal(pending.length, 1);

        await flush();
        assert.equal(
          mock.captured.at(-1)?.properties.event_type,
          "user_signed_out",
        );
        assert.equal(
          mock.captured.at(-1)?.properties.user_email,
          "active@example.com",
        );
      }
    } finally {
      mock.restore();
    }
  });
});
