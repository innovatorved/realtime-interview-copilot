import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import type { Env } from "../env";
import {
  _setSessionLoaderForTest,
  getAuthenticatedUser,
  getAuthenticatedUserAllowPending,
} from "./auth";

function createSqliteD1(opts?: {
  failUserFlagLookup?: boolean;
  onQuery?: (sql: string) => void;
}) {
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
  `);

  const maybeFail = (sqlStr: string) => {
    opts?.onQuery?.(sqlStr);
    if (
      opts?.failUserFlagLookup &&
      /^select\s+"isApproved",\s+"isBanned",\s+"role"\s+from\s+"user"/i.test(
        sqlStr,
      )
    ) {
      throw new Error("Simulated D1 flag lookup error");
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
        maybeFail(sqlStr);
        const row = sqlite.prepare(sqlStr).get(...params) as
          | Record<string, unknown>
          | undefined;
        if (!row) return null;
        if (col) return (row[col] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        maybeFail(sqlStr);
        const results = sqlite.prepare(sqlStr).all(...params) as T[];
        return { results, success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        maybeFail(sqlStr);
        const rows = sqlite.prepare(sqlStr).all(...params) as Record<
          string,
          unknown
        >[];
        return rows.map((r) => Object.values(r) as unknown as T);
      },
      async run() {
        maybeFail(sqlStr);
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

function seedUserAndSession(
  sqlite: DatabaseSync,
  opts: {
    userId: string;
    email: string;
    name: string;
    role?: "admin" | "user";
    isApproved?: boolean;
    isBanned?: boolean;
    token: string;
    sessionId: string;
  },
) {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + 3600;
  sqlite
    .prepare(
      `INSERT INTO user (id, name, email, emailVerified, role, isApproved, isBanned, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.userId,
      opts.name,
      opts.email,
      opts.role ?? "user",
      opts.isApproved ? 1 : 0,
      opts.isBanned ? 1 : 0,
      nowSec,
      nowSec,
    );
  sqlite
    .prepare(
      `INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(opts.sessionId, expSec, opts.token, nowSec, nowSec, opts.userId);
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

function createMockKv() {
  const store = new Map<string, string>();
  const kv = {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
  } as unknown as KVNamespace;
  return { kv, store };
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

function createRequest(token?: string): Request {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return new Request("https://realtime-worker-api-prod.vedgupta.in/api/test", {
    headers,
  });
}

afterEach(() => {
  _setSessionLoaderForTest();
});

describe("worker auth middleware", () => {
  it("returns unauthorized when session is missing", async () => {
    const { d1 } = createSqliteD1();
    const env = createTestEnv(d1);
    const { ctx } = createExecCtx();
    const req = createRequest();

    assert.deepEqual(await getAuthenticatedUser(req, env, ctx), {
      error: "unauthorized",
    });
    assert.deepEqual(await getAuthenticatedUserAllowPending(req, env), {
      error: "unauthorized",
    });
  });

  it("logs and returns unauthorized when getSession throws", async () => {
    const { d1 } = createSqliteD1();
    const env = createTestEnv(d1);
    const { ctx } = createExecCtx();
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };

    try {
      _setSessionLoaderForTest(async () => {
        throw new Error("Simulated getSession failure");
      });

      const req = createRequest("tok_any");
      assert.deepEqual(await getAuthenticatedUser(req, env, ctx), {
        error: "unauthorized",
      });
      assert.deepEqual(await getAuthenticatedUserAllowPending(req, env), {
        error: "unauthorized",
      });

      assert.equal(warnings.length, 2);
      assert.equal(warnings[0][0], "[Worker] getSession failed:");
      assert.equal(warnings[1][0], "[Worker] getSession failed:");
    } finally {
      console.warn = origWarn;
    }
  });

  it("rejects banned session flags including truthy non-boolean values in both auth gates", async () => {
    const queries: string[] = [];
    const { d1 } = createSqliteD1({
      onQuery: (sql) => queries.push(sql),
    });
    const env = createTestEnv(d1);
    const { ctx } = createExecCtx();
    const req = createRequest("tok_banned_session");

    const bannedPayloads: Record<string, unknown>[] = [
      {
        id: "u_b1",
        email: "b1@example.com",
        name: "B1",
        isApproved: true,
        isBanned: true,
      },
      {
        id: "u_b2",
        email: "b2@example.com",
        name: "B2",
        isApproved: true,
        banned: true,
      },
      {
        id: "u_b3",
        email: "b3@example.com",
        name: "B3",
        isApproved: true,
        isBanned: 1,
      },
      {
        id: "u_b4",
        email: "b4@example.com",
        name: "B4",
        isApproved: true,
        banned: "1",
      },
    ];

    for (const user of bannedPayloads) {
      _setSessionLoaderForTest(async () => ({
        user: user as {
          id: string;
          email: string;
          name: string;
          isApproved?: unknown;
          isBanned?: unknown;
          banned?: unknown;
        },
      }));

      assert.deepEqual(await getAuthenticatedUser(req, env, ctx), {
        error: "banned",
      });
      assert.deepEqual(await getAuthenticatedUserAllowPending(req, env), {
        error: "banned",
      });
    }

    assert.equal(
      queries.length,
      0,
      "Expected no D1 fallback queries when session flags are already defined",
    );
  });

  it("skips D1 lookup in getAuthenticatedUserAllowPending when session ban flag is defined", async () => {
    const queries: string[] = [];
    const { d1 } = createSqliteD1({
      onQuery: (sql) => queries.push(sql),
    });
    const env = createTestEnv(d1);

    _setSessionLoaderForTest(async () => ({
      user: {
        id: "u_pending_fast",
        email: "pending-fast@example.com",
        name: "Pending Fast",
        isBanned: false,
      },
    }));

    const result = await getAuthenticatedUserAllowPending(
      createRequest("tok_fast"),
      env,
    );

    assert.deepEqual(result, {
      id: "u_pending_fast",
      email: "pending-fast@example.com",
      name: "Pending Fast",
    });
    assert.equal(queries.length, 0);
  });

  it("falls back to D1 ban lookup and rejects banned users in both auth gates", async () => {
    const queries: string[] = [];
    const { sqlite, d1 } = createSqliteD1({
      onQuery: (sql) => queries.push(sql),
    });
    seedUserAndSession(sqlite, {
      userId: "u_d1_banned",
      email: "d1-banned@example.com",
      name: "D1 Banned",
      isApproved: true,
      isBanned: true,
      token: "tok_d1_banned",
      sessionId: "sess_d1_banned",
    });

    const env = createTestEnv(d1);
    const { ctx } = createExecCtx();
    const req = createRequest("tok_d1_banned");

    // 1. Deterministic D1 fallback when session.user omits isBanned/banned
    _setSessionLoaderForTest(async () => ({
      user: {
        id: "u_d1_banned",
        email: "d1-banned@example.com",
        name: "D1 Banned",
        isApproved: true,
      },
    }));

    assert.deepEqual(await getAuthenticatedUser(req, env, ctx), {
      error: "banned",
    });
    assert.deepEqual(await getAuthenticatedUserAllowPending(req, env), {
      error: "banned",
    });
    assert.equal(
      queries.length,
      2,
      "Expected one D1 fallback lookup per auth gate when ban flags are absent",
    );

    // 2. End-to-end Better Auth session resolution against SQLite D1
    _setSessionLoaderForTest();
    assert.deepEqual(await getAuthenticatedUser(req, env, ctx), {
      error: "banned",
    });
    assert.deepEqual(await getAuthenticatedUserAllowPending(req, env), {
      error: "banned",
    });
  });

  it("logs and returns unauthorized when D1 flag lookup fails", async () => {
    const { d1 } = createSqliteD1({ failUserFlagLookup: true });
    const env = createTestEnv(d1);
    const { ctx } = createExecCtx();
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };

    try {
      _setSessionLoaderForTest(async () => ({
        user: {
          id: "u_db_err",
          email: "dberr@example.com",
          name: "DB Err",
        },
      }));

      const req = createRequest("tok_db_err");
      assert.deepEqual(await getAuthenticatedUser(req, env, ctx), {
        error: "unauthorized",
      });
      assert.deepEqual(await getAuthenticatedUserAllowPending(req, env), {
        error: "unauthorized",
      });

      assert.equal(warnings.length, 2);
      assert.equal(warnings[0][0], "[Worker] flag lookup failed:");
      assert.equal(warnings[1][0], "[Worker] flag lookup failed:");
    } finally {
      console.warn = origWarn;
    }
  });

  it("rejects pending-approval users in getAuthenticatedUser and allows them in getAuthenticatedUserAllowPending without updating lastActiveAt", async () => {
    const { sqlite, d1 } = createSqliteD1();
    seedUserAndSession(sqlite, {
      userId: "u_pending",
      email: "pending@example.com",
      name: "Pending User",
      isApproved: false,
      isBanned: false,
      token: "tok_pending",
      sessionId: "sess_pending",
    });

    const { kv } = createMockKv();
    const env = createTestEnv(d1, { CONFIG_KV: kv });
    const { ctx, pending } = createExecCtx();
    const req = createRequest("tok_pending");

    assert.deepEqual(await getAuthenticatedUser(req, env, ctx), {
      error: "pending_approval",
    });
    assert.equal(pending.length, 0);

    assert.deepEqual(await getAuthenticatedUserAllowPending(req, env), {
      id: "u_pending",
      email: "pending@example.com",
      name: "Pending User",
    });

    const row = sqlite
      .prepare("SELECT lastActiveAt FROM user WHERE id = ?")
      .get("u_pending") as { lastActiveAt: number | null };
    assert.equal(row.lastActiveAt, null);
  });

  it("preserves admin role and ADMIN_EMAILS approval overrides in getAuthenticatedUser and schedules KV-throttled lastActiveAt", async () => {
    const { sqlite, d1 } = createSqliteD1();
    seedUserAndSession(sqlite, {
      userId: "u_env_admin",
      email: "admin@vedgupta.in",
      name: "Env Admin",
      role: "user",
      isApproved: false,
      isBanned: false,
      token: "tok_env_admin",
      sessionId: "sess_env_admin",
    });
    seedUserAndSession(sqlite, {
      userId: "u_role_admin",
      email: "role-admin@example.com",
      name: "Role Admin",
      role: "admin",
      isApproved: false,
      isBanned: false,
      token: "tok_role_admin",
      sessionId: "sess_role_admin",
    });

    const { kv, store } = createMockKv();
    const env = createTestEnv(d1, { CONFIG_KV: kv });

    const exec1 = createExecCtx();
    assert.deepEqual(
      await getAuthenticatedUser(
        createRequest("tok_env_admin"),
        env,
        exec1.ctx,
      ),
      {
        id: "u_env_admin",
        email: "admin@vedgupta.in",
        name: "Env Admin",
      },
    );
    assert.equal(exec1.pending.length, 1);
    await exec1.flush();

    const envAdminRow = sqlite
      .prepare("SELECT lastActiveAt FROM user WHERE id = ?")
      .get("u_env_admin") as { lastActiveAt: number | null };
    assert.ok(envAdminRow.lastActiveAt !== null);
    assert.equal(store.size, 1);

    const exec2 = createExecCtx();
    assert.deepEqual(
      await getAuthenticatedUser(
        createRequest("tok_role_admin"),
        env,
        exec2.ctx,
      ),
      {
        id: "u_role_admin",
        email: "role-admin@example.com",
        name: "Role Admin",
      },
    );
    await exec2.flush();
  });
});
