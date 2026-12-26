import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { APIError } from "better-auth/api";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../../../db/schema";
import { buildUserStatsSelect, USAGE_EVENT_BASE_SELECT } from "../helpers";
import { verifyTargetUserIds } from "./announcements";

function createTestD1(options: { reverseRows?: boolean } = {}) {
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
  `);

  const executedQueries: Array<{ sql: string; params: unknown[] }> = [];

  const d1 = {
    prepare(query: string) {
      const makeStmt = (params: unknown[]) => ({
        bind: (...next: unknown[]) => makeStmt(next),
        async all() {
          executedQueries.push({ sql: query, params });
          const rows = sqlite
            .prepare(query)
            .all(...(params as (string | number | null)[]));
          return {
            results: options.reverseRows ? [...rows].reverse() : rows,
            success: true,
            meta: {},
          };
        },
        async raw() {
          executedQueries.push({ sql: query, params });
          const stmt = sqlite.prepare(query);
          const rows = stmt.all(
            ...(params as (string | number | null)[]),
          ) as Record<string, unknown>[];
          const ordered = options.reverseRows ? [...rows].reverse() : rows;
          return ordered.map((row) => Object.values(row));
        },
        async first(col?: string) {
          executedQueries.push({ sql: query, params });
          const row = sqlite
            .prepare(query)
            .get(...(params as (string | number | null)[])) as
            | Record<string, unknown>
            | undefined;
          if (!row) return null;
          return col ? row[col] : row;
        },
        async run() {
          executedQueries.push({ sql: query, params });
          sqlite.prepare(query).run(...(params as (string | number | null)[]));
          return { results: [], success: true, meta: {} };
        },
      });
      return makeStmt([]);
    },
  } as unknown as D1Database;

  const insertUser = (id: string) => {
    const now = Math.floor(Date.now() / 1000);
    sqlite
      .prepare(
        `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt)
         VALUES (?, ?, ?, 1, ?, ?)`,
      )
      .run(id, `User ${id}`, `${id}@example.com`, now, now);
  };

  return {
    db: drizzle(d1, { schema }),
    insertUser,
    executedQueries,
    close: () => sqlite.close(),
  };
}

describe("verifyTargetUserIds", () => {
  it("deduplicates IDs, filters unknown users, and preserves input order", async () => {
    const { db, insertUser, executedQueries, close } = createTestD1({
      reverseRows: true,
    });
    try {
      insertUser("user_a");
      insertUser("user_b");
      insertUser("user_d");

      const result = await verifyTargetUserIds(db, [
        "user_d",
        "user_missing",
        "user_a",
        "user_d",
        "user_b",
        "user_a",
      ]);

      assert.deepEqual(result, ["user_d", "user_a", "user_b"]);
      assert.equal(executedQueries.length, 1);
      assert.deepEqual(executedQueries[0].params, [
        "user_d",
        "user_missing",
        "user_a",
        "user_b",
      ]);
    } finally {
      close();
    }
  });

  it("chunks lookups into 80-item batches while preserving input order across chunks", async () => {
    const { db, insertUser, executedQueries, close } = createTestD1({
      reverseRows: true,
    });
    try {
      const inputIds = Array.from({ length: 170 }, (_, i) => `user_${i}`);
      for (const id of [
        "user_169",
        "user_85",
        "user_80",
        "user_0",
        "user_42",
      ]) {
        insertUser(id);
      }

      const result = await verifyTargetUserIds(db, inputIds);

      assert.deepEqual(
        executedQueries.map((q) => q.params.length),
        [80, 80, 10],
      );
      assert.deepEqual(result, [
        "user_0",
        "user_42",
        "user_80",
        "user_85",
        "user_169",
      ]);
    } finally {
      close();
    }
  });

  it("throws BAD_REQUEST when none of targetUserIds exist", async () => {
    const { db, insertUser, close } = createTestD1();
    try {
      insertUser("user_other");

      await assert.rejects(
        () => verifyTargetUserIds(db, ["user_missing_1", "user_missing_2"]),
        (err: unknown) =>
          err instanceof APIError &&
          err.status === "BAD_REQUEST" &&
          err.message === "None of targetUserIds exist",
      );
    } finally {
      close();
    }
  });

  it("throws BAD_REQUEST when targetUserIds is empty", async () => {
    const { db, insertUser, executedQueries, close } = createTestD1();
    try {
      insertUser("user_a");

      await assert.rejects(
        () => verifyTargetUserIds(db, []),
        (err: unknown) =>
          err instanceof APIError &&
          err.status === "BAD_REQUEST" &&
          err.message === "None of targetUserIds exist",
      );
      assert.equal(executedQueries.length, 0);
    } finally {
      close();
    }
  });
});

describe("self-hosted-admin shared D1 select helpers", () => {
  it("USAGE_EVENT_BASE_SELECT exposes the 13 shared columns without metadata", () => {
    const keys = Object.keys(USAGE_EVENT_BASE_SELECT);
    assert.equal(keys.length, 13);
    assert.equal("metadata" in USAGE_EVENT_BASE_SELECT, false);
    assert.deepEqual(keys, [
      "id",
      "userId",
      "userEmail",
      "action",
      "flag",
      "model",
      "promptChars",
      "responseChars",
      "durationMs",
      "status",
      "errorCode",
      "ipAddress",
      "createdAt",
    ]);
  });

  it("buildUserStatsSelect returns the 5 shared user stat expressions", () => {
    const now = new Date();
    const select = buildUserStatsSelect(
      new Date(now.getTime() - 86_400_000),
      new Date(now.getTime() - 7 * 86_400_000),
    );
    assert.deepEqual(Object.keys(select), [
      "totalUsers",
      "pendingApproval",
      "bannedUsers",
      "newUsers24h",
      "newUsersWeek",
    ]);
  });
});
