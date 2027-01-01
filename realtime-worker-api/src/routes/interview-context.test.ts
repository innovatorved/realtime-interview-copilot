import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { interviewProfile, userInterviewContext } from "../db/schema";
import type { Env } from "../env";
import { _setSessionLoaderForTest } from "../middleware/auth";
import {
  interviewProfileCreateSchema,
  interviewProfilePatchSchema,
  MAX_INTERVIEW_NOTES_CHARS,
  MAX_JD_TEXT_CHARS,
  MAX_PROFILES_PER_USER,
  MAX_RESUME_TEXT_CHARS,
  MAX_SUPPORTING_DOC_CHARS,
  MAX_SUPPORTING_DOCS,
  MAX_SUPPORTING_DOCS_TOTAL_CHARS,
  supportingDocumentsSchema,
} from "../schemas/interview-context";
import {
  activateUserProfile,
  createUserProfile,
  deleteUserProfile,
  ensureUserProfiles,
  getActiveProfileRow,
  getActiveUserContext,
  handleActivateInterviewProfile,
  handleCreateInterviewProfile,
  handleDeleteInterviewProfile,
  handleGetInterviewContext,
  handleListInterviewProfiles,
  handlePatchInterviewContext,
  handleUpdateInterviewProfile,
  patchActiveUserContext,
  updateUserProfile,
} from "./interview-context";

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
    CREATE TABLE user_interview_context (
      userId TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      interviewNotes TEXT,
      resumeText TEXT,
      resumeFileName TEXT,
      jobDescription TEXT,
      updatedAt INTEGER NOT NULL
    );
  `);

  const migrationSql = readFileSync(
    resolve(process.cwd(), "drizzle/0020_add_interview_profile.sql"),
    "utf8",
  );
  sqlite.exec(migrationSql);
  const createdIdxMigrationSql = readFileSync(
    resolve(
      process.cwd(),
      "drizzle/0022_add_interview_profile_user_created_idx.sql",
    ),
    "utf8",
  );
  sqlite.exec(createdIdxMigrationSql);
  const supportingDocsMigrationSql = readFileSync(
    resolve(
      process.cwd(),
      "drizzle/0024_add_interview_profile_supporting_docs.sql",
    ),
    "utf8",
  );
  sqlite.exec(supportingDocsMigrationSql);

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

  const metrics = { queries: 0, roundTrips: 0, bytesRead: 0 };
  const resetMetrics = () => {
    metrics.queries = 0;
    metrics.roundTrips = 0;
    metrics.bytesRead = 0;
  };
  const recordRows = (rows: unknown[]) => {
    metrics.bytesRead += Buffer.byteLength(JSON.stringify(rows), "utf8");
  };

  const wrapStmt = (sqlStr: string, boundArgs: unknown[] = []) => {
    const normalize = (v: unknown) => (v === undefined ? null : v);
    const params = boundArgs.map(normalize) as (
      | string
      | number
      | bigint
      | Uint8Array
      | null
    )[];
    const executeAll = (inBatch = false) => {
      metrics.queries += 1;
      if (!inBatch) metrics.roundTrips += 1;
      const stmt = sqlite.prepare(sqlStr);
      const results = stmt.all(...params) as Record<string, unknown>[];
      recordRows(results);
      return { results, success: true, meta: {} };
    };
    return {
      bind(...args: unknown[]) {
        return wrapStmt(sqlStr, args);
      },
      async first<T = Record<string, unknown>>(
        col?: string,
      ): Promise<T | null> {
        metrics.queries += 1;
        metrics.roundTrips += 1;
        const stmt = sqlite.prepare(sqlStr);
        const row = stmt.get(...params) as Record<string, unknown> | undefined;
        if (row) recordRows([row]);
        if (!row) return null;
        if (col) return (row[col] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        return executeAll(false) as unknown as {
          results: T[];
          success: true;
          meta: Record<string, unknown>;
        };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const { results } = executeAll(false);
        return results.map((r) => Object.values(r) as unknown as T);
      },
      async run() {
        metrics.queries += 1;
        metrics.roundTrips += 1;
        const stmt = sqlite.prepare(sqlStr);
        const info = stmt.run(...params);
        return {
          results: [],
          success: true,
          meta: { changes: Number(info.changes ?? 0) },
        };
      },
      _execInBatch() {
        return executeAll(true);
      },
    };
  };

  const d1 = {
    prepare(sqlStr: string) {
      return wrapStmt(sqlStr);
    },
    async batch(stmts: ReturnType<typeof wrapStmt>[]) {
      metrics.roundTrips += 1;
      return stmts.map((s) => s._execInBatch());
    },
    async exec(sqlStr: string) {
      sqlite.exec(sqlStr);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;

  return { sqlite, d1, db: getDb({ DB: d1 }), metrics, resetMetrics };
}

describe("interview profile Zod schemas", () => {
  it("enforces field character limits per profile", () => {
    const valid = interviewProfileCreateSchema.safeParse({
      name: "Stripe · Staff Backend",
      company: "Stripe",
      stage: "System Design",
      resumeText: "a".repeat(MAX_RESUME_TEXT_CHARS),
      jobDescription: "b".repeat(MAX_JD_TEXT_CHARS),
      interviewNotes: "c".repeat(MAX_INTERVIEW_NOTES_CHARS),
    });
    assert.equal(valid.success, true);

    assert.equal(
      interviewProfilePatchSchema.safeParse({
        resumeText: "a".repeat(MAX_RESUME_TEXT_CHARS + 1),
      }).success,
      false,
    );
    assert.equal(
      interviewProfilePatchSchema.safeParse({
        jobDescription: "b".repeat(MAX_JD_TEXT_CHARS + 1),
      }).success,
      false,
    );
    assert.equal(
      interviewProfilePatchSchema.safeParse({
        interviewNotes: "c".repeat(MAX_INTERVIEW_NOTES_CHARS + 1),
      }).success,
      false,
    );
  });

  it("validates supportingDocs limits, categories, and combined char cap", () => {
    const validDoc = (idx: number, contentLen = 100) => ({
      id: `doc-${idx}`,
      title: `Material ${idx}`,
      fileName: `material-${idx}.md`,
      category: "STAR Stories" as const,
      content: "x".repeat(contentLen),
      enabled: true,
    });

    // Valid: 5 docs within combined 16,000-char cap (5 * 3,200 = 16,000)
    assert.equal(
      supportingDocumentsSchema.safeParse([
        validDoc(1, 3200),
        validDoc(2, 3200),
        validDoc(3, 3200),
        validDoc(4, 3200),
        validDoc(5, 3200),
      ]).success,
      true,
    );

    // Rejects > 5 documents
    assert.equal(
      supportingDocumentsSchema.safeParse([
        validDoc(1),
        validDoc(2),
        validDoc(3),
        validDoc(4),
        validDoc(5),
        validDoc(6),
      ]).success,
      false,
    );

    // Rejects unknown category
    assert.equal(
      interviewProfilePatchSchema.safeParse({
        supportingDocs: [
          {
            ...validDoc(1),
            category: "Unknown Tag",
          },
        ],
      }).success,
      false,
    );

    // Rejects per-doc content > 4,000 chars
    assert.equal(
      supportingDocumentsSchema.safeParse([
        validDoc(1, MAX_SUPPORTING_DOC_CHARS + 1),
      ]).success,
      false,
    );

    // Rejects combined content > 16,000 chars across valid individual docs
    const overCombined = supportingDocumentsSchema.safeParse([
      validDoc(1, MAX_SUPPORTING_DOC_CHARS),
      validDoc(2, MAX_SUPPORTING_DOC_CHARS),
      validDoc(3, MAX_SUPPORTING_DOC_CHARS),
      validDoc(4, MAX_SUPPORTING_DOC_CHARS),
      validDoc(5, 1),
    ]);
    assert.equal(overCombined.success, false);
    assert.equal(MAX_SUPPORTING_DOCS, 5);
    assert.equal(MAX_SUPPORTING_DOCS_TOTAL_CHARS, 16000);

    // Rejects duplicate document IDs
    assert.equal(
      supportingDocumentsSchema.safeParse([validDoc(1), validDoc(1)]).success,
      false,
    );
  });
});

describe("interview profiles D1 service & migration", () => {
  it("lazily migrates legacy user_interview_context row into an active default profile on first read", async () => {
    const { db } = createTestD1();
    const legacyUpdatedAt = new Date("2026-01-15T10:00:00Z");

    await db.insert(userInterviewContext).values({
      userId: "user-1",
      interviewNotes: "Emphasize distributed systems",
      resumeText: "Alex Chen Resume",
      resumeFileName: "alex-resume.pdf",
      jobDescription: "Staff Backend Engineer",
      updatedAt: legacyUpdatedAt,
    });

    const { profiles, activeProfile } = await ensureUserProfiles(db, "user-1");
    assert.equal(profiles.length, 1);
    assert.ok(activeProfile);
    assert.equal(activeProfile.name, "Default Profile");
    assert.equal(activeProfile.isActive, true);
    assert.equal(activeProfile.interviewNotes, "Emphasize distributed systems");
    assert.equal(activeProfile.resumeText, "Alex Chen Resume");
    assert.equal(activeProfile.resumeFileName, "alex-resume.pdf");
    assert.equal(activeProfile.jobDescription, "Staff Backend Engineer");

    // Re-running ensureUserProfiles is idempotent.
    const secondRead = await ensureUserProfiles(db, "user-1");
    assert.equal(secondRead.profiles.length, 1);
    assert.equal(secondRead.activeProfile?.id, activeProfile.id);
  });

  it("supports SQL migration 0020 for pre-existing user_interview_context rows", async () => {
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
      CREATE TABLE user_interview_context (
        userId TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
        interviewNotes TEXT,
        resumeText TEXT,
        resumeFileName TEXT,
        jobDescription TEXT,
        updatedAt INTEGER NOT NULL
      );
    `);
    sqlite
      .prepare(
        `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "u-legacy",
        "Legacy User",
        "legacy@example.com",
        1,
        1700000000,
        1700000000,
      );
    sqlite
      .prepare(
        `INSERT INTO user_interview_context (userId, interviewNotes, resumeText, resumeFileName, jobDescription, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "u-legacy",
        "Legacy notes",
        "Legacy resume",
        "legacy.pdf",
        "Legacy JD",
        1700000100,
      );

    const migrationSql = readFileSync(
      resolve(process.cwd(), "drizzle/0020_add_interview_profile.sql"),
      "utf8",
    );
    sqlite.exec(migrationSql);

    const migrated = sqlite
      .prepare(`SELECT * FROM interview_profile WHERE userId = ?`)
      .all("u-legacy") as Record<string, unknown>[];
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].name, "Default Profile");
    assert.equal(migrated[0].isActive, 1);
    assert.equal(migrated[0].resumeFileName, "legacy.pdf");
    assert.equal(migrated[0].jobDescription, "Legacy JD");
  });

  it("creates, updates, switches, and isolates profiles across users", async () => {
    const { db } = createTestD1();

    const stripeRes = await createUserProfile(db, "user-1", {
      name: "Stripe · Staff Backend",
      company: "Stripe",
      stage: "System Design",
      interviewNotes: "Idempotency keys",
      resumeText: "Stripe tailored resume",
      resumeFileName: "alex-stripe.pdf",
      jobDescription: "Core Payments",
    });
    assert.equal(stripeRes.ok, true);
    if (!stripeRes.ok) return;

    const cfRes = await createUserProfile(db, "user-1", {
      name: "Cloudflare · Systems Eng",
      company: "Cloudflare",
      stage: "Technical",
      interviewNotes: "Workers runtime",
      resumeText: "Cloudflare tailored resume",
      resumeFileName: "alex-cf.pdf",
      jobDescription: "Edge Systems",
    });
    assert.equal(cfRes.ok, true);
    if (!cfRes.ok) return;

    // Newly created profile is active by default, and legacy GET reads it.
    let legacyCtx = await getActiveUserContext(db, "user-1");
    assert.equal(legacyCtx.resumeFileName, "alex-cf.pdf");
    assert.equal(legacyCtx.jobDescription, "Edge Systems");

    // Switch back to Stripe.
    const activated = await activateUserProfile(
      db,
      "user-1",
      stripeRes.profile.id,
    );
    assert.ok(activated);
    assert.equal(activated.isActive, true);

    legacyCtx = await getActiveUserContext(db, "user-1");
    assert.equal(legacyCtx.resumeFileName, "alex-stripe.pdf");

    // Backward-compatible PATCH updates the active (Stripe) profile without touching Cloudflare.
    const patchedCtx = await patchActiveUserContext(db, "user-1", {
      interviewNotes: "Updated Stripe notes",
    });
    assert.equal(patchedCtx.interviewNotes, "Updated Stripe notes");

    const updatedCf = await updateUserProfile(db, "user-1", cfRes.profile.id, {
      stage: "Final Round",
    });
    assert.equal(updatedCf?.stage, "Final Round");

    // Cross-user isolation: user-2 cannot update or activate user-1's profile.
    assert.equal(
      await updateUserProfile(db, "user-2", stripeRes.profile.id, {
        name: "Hacked",
      }),
      null,
    );
    assert.equal(
      await activateUserProfile(db, "user-2", stripeRes.profile.id),
      null,
    );
  });

  it("enforces the 20-profile cap per user", async () => {
    const { db } = createTestD1();
    for (let i = 1; i <= MAX_PROFILES_PER_USER; i++) {
      const res = await createUserProfile(db, "user-1", {
        name: `Profile ${i}`,
      });
      assert.equal(res.ok, true);
    }

    const overflow = await createUserProfile(db, "user-1", {
      name: "Profile 21",
    });
    assert.equal(overflow.ok, false);
    if (!overflow.ok) {
      assert.equal(overflow.status, 400);
      assert.match(overflow.error, /20/);
    }
  });

  it("activates most recently updated remaining profile on delete, or resets to empty default when none remain", async () => {
    const { db } = createTestD1();

    const p1 = await createUserProfile(db, "user-1", { name: "Older Profile" });
    assert.equal(p1.ok, true);
    if (!p1.ok) return;

    const p2 = await createUserProfile(db, "user-1", { name: "Newer Profile" });
    assert.equal(p2.ok, true);
    if (!p2.ok) return;

    const p3 = await createUserProfile(db, "user-1", {
      name: "Active Profile",
    });
    assert.equal(p3.ok, true);
    if (!p3.ok) return;

    // Explicitly set deterministic updatedAt timestamps so p2 is strictly newer than p1.
    await db
      .update(interviewProfile)
      .set({ updatedAt: new Date("2026-01-01T00:00:00Z") })
      .where(
        // Use direct eq via updateUserProfile or sql? Import eq below? Let's just use Drizzle eq.
        (await import("drizzle-orm")).eq(interviewProfile.id, p1.profile.id),
      );
    await db
      .update(interviewProfile)
      .set({ updatedAt: new Date("2026-02-01T00:00:00Z") })
      .where(
        (await import("drizzle-orm")).eq(interviewProfile.id, p2.profile.id),
      );

    // Delete active profile (p3) -> p2 should become active.
    const del1 = await deleteUserProfile(db, "user-1", p3.profile.id);
    assert.ok(del1);
    assert.equal(del1.activeProfileId, p2.profile.id);
    assert.equal(del1.profiles.length, 2);

    // Delete p2 -> p1 should become active.
    const del2 = await deleteUserProfile(db, "user-1", p2.profile.id);
    assert.ok(del2);
    assert.equal(del2.activeProfileId, p1.profile.id);
    assert.equal(del2.profiles.length, 1);

    // Delete last remaining profile (p1) -> resets to a fresh empty Default Profile.
    const del3 = await deleteUserProfile(db, "user-1", p1.profile.id);
    assert.ok(del3);
    assert.equal(del3.profiles.length, 1);
    assert.equal(del3.profiles[0].name, "Default Profile");
    assert.equal(del3.profiles[0].isActive, true);
    assert.equal(del3.profiles[0].interviewNotes, null);
    assert.equal(del3.profiles[0].resumeText, null);
    assert.equal(del3.profiles[0].jobDescription, null);
    assert.equal(del3.profiles[0].supportingDocsJson, null);
  });

  it("persists and updates supportingDocsJson while loading legacy null rows safely", async () => {
    const { db, sqlite } = createTestD1();

    // Insert a legacy profile row with supportingDocsJson = NULL
    const nowSec = Math.floor(Date.now() / 1000);
    sqlite
      .prepare(
        `INSERT INTO interview_profile (id, userId, name, isActive, createdAt, updatedAt, supportingDocsJson) VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run("legacy-null-prof", "user-1", "Legacy Profile", 1, nowSec, nowSec);

    const initial = await ensureUserProfiles(db, "user-1");
    assert.equal(initial.profiles.length, 1);
    assert.equal(initial.activeProfile?.supportingDocsJson, null);

    // Updating notes on a legacy null row succeeds without errors
    const patchedNotes = await updateUserProfile(
      db,
      "user-1",
      "legacy-null-prof",
      { interviewNotes: "Focus on reliability" },
    );
    assert.equal(patchedNotes?.interviewNotes, "Focus on reliability");
    assert.equal(patchedNotes?.supportingDocsJson, null);

    // Attaching categorized supporting documents persists JSON cleanly
    const docs = [
      {
        id: "doc-star-1",
        title: "STAR Leadership Stories",
        fileName: "STAR_Leadership_Stories.md",
        category: "STAR Stories" as const,
        content: "Led payments migration reducing p99 latency by 40%.",
        enabled: true,
      },
      {
        id: "doc-playbook-1",
        title: "System Design Playbook",
        fileName: "Distributed_Systems_Playbook.docx",
        category: "Playbook" as const,
        content: "Idempotency keys, outbox pattern, double-entry ledger.",
        enabled: false,
      },
    ];
    const withDocs = await updateUserProfile(db, "user-1", "legacy-null-prof", {
      supportingDocs: docs,
    });
    assert.ok(withDocs?.supportingDocsJson);
    assert.deepEqual(JSON.parse(withDocs.supportingDocsJson), docs);

    // Legacy context endpoint also reads supportingDocs without error
    const legacyCtx = await getActiveUserContext(db, "user-1");
    assert.equal(legacyCtx.supportingDocs.length, 2);
    assert.equal(legacyCtx.supportingDocs[0].category, "STAR Stories");
    assert.equal(legacyCtx.supportingDocs[1].enabled, false);

    // Creating a new profile with supportingDocs stores them directly
    const created = await createUserProfile(db, "user-1", {
      name: "Stripe · Staff Backend",
      supportingDocs: [docs[0]],
    });
    assert.equal(created.ok, true);
    if (created.ok) {
      assert.ok(created.profile.supportingDocsJson);
      assert.deepEqual(JSON.parse(created.profile.supportingDocsJson), [
        docs[0],
      ]);
    }
  });

  it("recovers missing active flag and lazily migrates legacy context in getActiveProfileRow", async () => {
    const { db } = createTestD1();

    // Legacy migration path when no interview_profile rows exist.
    await db.insert(userInterviewContext).values({
      userId: "user-1",
      interviewNotes: "Legacy notes",
      resumeText: "Legacy resume",
      resumeFileName: "legacy.pdf",
      jobDescription: "Legacy JD",
      updatedAt: new Date("2026-01-10T00:00:00Z"),
    });

    const migrated = await getActiveProfileRow(db, "user-1");
    assert.ok(migrated);
    assert.equal(migrated.id, "legacy-user-1");
    assert.equal(migrated.name, "Default Profile");
    assert.equal(migrated.isActive, true);
    assert.equal(migrated.resumeText, "Legacy resume");

    // Missing active flag recovery promotes the most recently updated profile.
    const second = await createUserProfile(db, "user-1", {
      name: "Second Profile",
      resumeText: "Second resume",
    });
    assert.equal(second.ok, true);
    if (!second.ok) return;

    await db
      .update(interviewProfile)
      .set({ isActive: false, updatedAt: new Date("2026-01-05T00:00:00Z") })
      .where(eq(interviewProfile.id, migrated.id));
    await db
      .update(interviewProfile)
      .set({ isActive: false, updatedAt: new Date("2026-02-05T00:00:00Z") })
      .where(eq(interviewProfile.id, second.profile.id));

    const recovered = await getActiveProfileRow(db, "user-1");
    assert.ok(recovered);
    assert.equal(recovered.id, second.profile.id);
    assert.equal(recovered.isActive, true);

    // Subsequent read hits the active row directly.
    const activeAgain = await getActiveProfileRow(db, "user-1");
    assert.equal(activeAgain?.id, second.profile.id);
  });

  it("migrates legacy context on first createUserProfile and preserves activeProfileId when isActive is false", async () => {
    const { db } = createTestD1();

    await db.insert(userInterviewContext).values({
      userId: "user-1",
      interviewNotes: "Legacy notes",
      resumeText: "Legacy resume",
      resumeFileName: "legacy.pdf",
      jobDescription: "Legacy JD",
      updatedAt: new Date("2026-01-10T00:00:00Z"),
    });

    const inactive = await createUserProfile(db, "user-1", {
      name: "Secondary Profile",
      isActive: false,
    });
    assert.equal(inactive.ok, true);
    if (!inactive.ok) return;
    assert.equal(inactive.profile.isActive, false);
    assert.equal(inactive.activeProfileId, "legacy-user-1");

    const { profiles, activeProfile } = await ensureUserProfiles(db, "user-1");
    assert.equal(profiles.length, 2);
    assert.equal(activeProfile?.id, "legacy-user-1");
  });

  it("uses active-profile and createdAt indexes in EXPLAIN QUERY PLAN", () => {
    const { sqlite } = createTestD1();

    const activePlan = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN SELECT * FROM interview_profile WHERE userId = ? AND isActive = 1 LIMIT 1`,
      )
      .all("user-1") as { detail: string }[];
    const activeDetails = activePlan.map((row) => row.detail).join(" | ");
    assert.match(
      activeDetails,
      /SEARCH interview_profile USING INDEX interview_profile_user_active_idx \(userId=\? AND isActive=\?\)/,
    );

    const listPlan = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN SELECT * FROM interview_profile WHERE userId = ? ORDER BY createdAt DESC`,
      )
      .all("user-1") as { detail: string }[];
    const listDetails = listPlan.map((row) => row.detail).join(" | ");
    assert.match(
      listDetails,
      /SEARCH interview_profile USING INDEX interview_profile_user_created_idx \(userId=\?\)/,
    );
    assert.doesNotMatch(listDetails, /USE TEMP B-TREE FOR ORDER BY/);
  });

  it("keeps D1 round-trips and bytes read bounded with 20 max-size profiles", async () => {
    const { db, metrics, resetMetrics } = createTestD1();
    const resumeText = "r".repeat(MAX_RESUME_TEXT_CHARS);
    const jobDescription = "j".repeat(MAX_JD_TEXT_CHARS);
    const interviewNotes = "n".repeat(MAX_INTERVIEW_NOTES_CHARS);

    const profileIds: string[] = [];
    for (let i = 1; i <= MAX_PROFILES_PER_USER - 1; i++) {
      const res = await createUserProfile(db, "user-1", {
        name: `Profile ${i}`,
        company: `Company ${i}`,
        stage: "System Design",
        resumeText,
        jobDescription,
        interviewNotes,
      });
      assert.equal(res.ok, true);
      if (res.ok) profileIds.push(res.profile.id);
    }

    // Creating the 20th profile: 1 metadata query + 1 batched deactivate/insert = 2 round-trips.
    resetMetrics();
    const created20 = await createUserProfile(db, "user-1", {
      name: "Profile 20",
      company: "Company 20",
      stage: "Final",
      resumeText,
      jobDescription,
      interviewNotes,
    });
    assert.equal(created20.ok, true);
    assert.equal(metrics.roundTrips, 2);
    assert.equal(metrics.queries, 3);
    assert.ok(
      metrics.bytesRead < 20_000,
      `Expected createUserProfile bytesRead < 20_000, got ${metrics.bytesRead}`,
    );
    if (created20.ok) profileIds.push(created20.profile.id);

    // getActiveUserContext reads only the 1 active row (~14 KB instead of ~280 KB).
    resetMetrics();
    const activeCtx = await getActiveUserContext(db, "user-1");
    assert.equal(activeCtx.resumeText?.length, MAX_RESUME_TEXT_CHARS);
    assert.equal(metrics.roundTrips, 1);
    assert.equal(metrics.queries, 1);
    assert.ok(
      metrics.bytesRead < 20_000,
      `Expected getActiveUserContext bytesRead < 20_000, got ${metrics.bytesRead}`,
    );

    // patchActiveUserContext reads only the active row + updates it in 2 round-trips.
    resetMetrics();
    const patchedCtx = await patchActiveUserContext(db, "user-1", {
      interviewNotes: "u".repeat(MAX_INTERVIEW_NOTES_CHARS),
    });
    assert.equal(patchedCtx.interviewNotes?.length, MAX_INTERVIEW_NOTES_CHARS);
    assert.equal(metrics.roundTrips, 2);
    assert.equal(metrics.queries, 2);
    assert.ok(
      metrics.bytesRead < 35_000,
      `Expected patchActiveUserContext bytesRead < 35_000, got ${metrics.bytesRead}`,
    );

    // activateUserProfile verifies ownership with SELECT id + batches deactivate/activate in 2 round-trips.
    resetMetrics();
    const activated = await activateUserProfile(db, "user-1", profileIds[0]);
    assert.ok(activated);
    assert.equal(activated.id, profileIds[0]);
    assert.equal(activated.isActive, true);
    assert.equal(metrics.roundTrips, 2);
    assert.equal(metrics.queries, 3);
    assert.ok(
      metrics.bytesRead < 20_000,
      `Expected activateUserProfile bytesRead < 20_000, got ${metrics.bytesRead}`,
    );

    // deleteUserProfile on an inactive profile takes 2 round-trips (DELETE RETURNING + SELECT remaining).
    resetMetrics();
    const delInactive = await deleteUserProfile(db, "user-1", profileIds[1]);
    assert.ok(delInactive);
    assert.equal(delInactive.activeProfileId, profileIds[0]);
    assert.equal(delInactive.profiles.length, 19);
    assert.equal(metrics.roundTrips, 2);
    assert.equal(metrics.queries, 2);

    // deleteUserProfile on the active profile takes 3 round-trips (DELETE RETURNING + SELECT remaining + batched promote).
    resetMetrics();
    const delActive = await deleteUserProfile(db, "user-1", profileIds[0]);
    assert.ok(delActive);
    assert.equal(delActive.profiles.length, 18);
    assert.equal(metrics.roundTrips, 3);
    assert.equal(metrics.queries, 4);
  });
});

describe("interview context & profiles HTTP route handlers", () => {
  const mockCtx = {
    waitUntil() {},
    passThroughOnException() {},
  } as unknown as ExecutionContext;

  const makeEnv = (d1: D1Database) => ({ DB: d1 }) as unknown as Env;

  const setAuthedUser = (
    user: {
      id: string;
      email: string;
      name: string;
      isApproved?: boolean;
      isBanned?: boolean;
    } | null,
  ) => {
    _setSessionLoaderForTest(async () => (user ? { user } : null));
  };

  const approvedUser1 = {
    id: "user-1",
    email: "alex@example.com",
    name: "Alex Chen",
    isApproved: true,
    isBanned: false,
  };

  const approvedUser2 = {
    id: "user-2",
    email: "sam@example.com",
    name: "Sam Lee",
    isApproved: true,
    isBanned: false,
  };

  const jsonRequest = (method: string, url: string, body: unknown) =>
    new Request(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const rawRequest = (method: string, url: string, rawBody: string) =>
    new Request(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: rawBody,
    });

  afterEach(() => {
    _setSessionLoaderForTest();
  });

  it("rejects unauthenticated, pending-approval, and banned requests across handlers", async () => {
    const { d1 } = createTestD1();
    const env = makeEnv(d1);

    setAuthedUser(null);
    const unauthResponses = await Promise.all([
      handleGetInterviewContext(
        new Request("https://api.example.com/api/interview-context"),
        env,
        mockCtx,
      ),
      handlePatchInterviewContext(
        jsonRequest("PATCH", "https://api.example.com/api/interview-context", {
          interviewNotes: "test",
        }),
        env,
        mockCtx,
      ),
      handleListInterviewProfiles(
        new Request("https://api.example.com/api/interview-profiles"),
        env,
        mockCtx,
      ),
      handleCreateInterviewProfile(
        jsonRequest("POST", "https://api.example.com/api/interview-profiles", {
          name: "Test",
        }),
        env,
        mockCtx,
      ),
      handleUpdateInterviewProfile(
        jsonRequest(
          "PATCH",
          "https://api.example.com/api/interview-profiles/profile-1",
          { name: "Updated" },
        ),
        env,
        mockCtx,
        "profile-1",
      ),
      handleActivateInterviewProfile(
        new Request(
          "https://api.example.com/api/interview-profiles/profile-1/activate",
          { method: "POST" },
        ),
        env,
        mockCtx,
        "profile-1",
      ),
      handleDeleteInterviewProfile(
        new Request(
          "https://api.example.com/api/interview-profiles/profile-1",
          { method: "DELETE" },
        ),
        env,
        mockCtx,
        "profile-1",
      ),
    ]);

    for (const res of unauthResponses) {
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { error: "Unauthorized" });
    }

    setAuthedUser({ ...approvedUser1, isApproved: false, isBanned: false });
    const pendingRes = await handleGetInterviewContext(
      new Request("https://api.example.com/api/interview-context"),
      env,
      mockCtx,
    );
    assert.equal(pendingRes.status, 403);
    assert.deepEqual(await pendingRes.json(), {
      error: "Account pending approval",
      code: "PENDING_APPROVAL",
    });

    setAuthedUser({ ...approvedUser1, isApproved: true, isBanned: true });
    const bannedRes = await handleListInterviewProfiles(
      new Request("https://api.example.com/api/interview-profiles"),
      env,
      mockCtx,
    );
    assert.equal(bannedRes.status, 403);
    assert.deepEqual(await bannedRes.json(), {
      error: "Account suspended",
      code: "BANNED_USER",
    });
  });

  it("handles GET and PATCH /api/interview-context validation and success paths", async () => {
    const { d1 } = createTestD1();
    const env = makeEnv(d1);
    setAuthedUser(approvedUser1);

    const emptyGet = await handleGetInterviewContext(
      new Request("https://api.example.com/api/interview-context"),
      env,
      mockCtx,
    );
    assert.equal(emptyGet.status, 200);
    const emptyBody = (await emptyGet.json()) as {
      context: { interviewNotes: string | null; updatedAt: string | null };
    };
    assert.equal(emptyBody.context.interviewNotes, null);
    assert.equal(emptyBody.context.updatedAt, null);

    const badJson = await handlePatchInterviewContext(
      rawRequest(
        "PATCH",
        "https://api.example.com/api/interview-context",
        "{not-json",
      ),
      env,
      mockCtx,
    );
    assert.equal(badJson.status, 400);
    assert.deepEqual(await badJson.json(), { error: "Invalid JSON" });

    const invalidPayload = await handlePatchInterviewContext(
      jsonRequest("PATCH", "https://api.example.com/api/interview-context", {
        interviewNotes: "x".repeat(MAX_INTERVIEW_NOTES_CHARS + 1),
      }),
      env,
      mockCtx,
    );
    assert.equal(invalidPayload.status, 400);
    const invalidPayloadBody = (await invalidPayload.json()) as {
      error: string;
    };
    assert.match(invalidPayloadBody.error, /interviewNotes:/);

    const patchRes = await handlePatchInterviewContext(
      jsonRequest("PATCH", "https://api.example.com/api/interview-context", {
        interviewNotes: "Focus on latency budgets",
        resumeText: "Alex Resume",
        resumeFileName: "alex.pdf",
        jobDescription: "Staff Systems Engineer",
      }),
      env,
      mockCtx,
    );
    assert.equal(patchRes.status, 200);
    const patchBody = (await patchRes.json()) as {
      ok: boolean;
      context: {
        interviewNotes: string | null;
        resumeText: string | null;
        resumeFileName: string | null;
        jobDescription: string | null;
      };
    };
    assert.equal(patchBody.ok, true);
    assert.equal(patchBody.context.interviewNotes, "Focus on latency budgets");
    assert.equal(patchBody.context.resumeFileName, "alex.pdf");

    const loadedGet = await handleGetInterviewContext(
      new Request("https://api.example.com/api/interview-context"),
      env,
      mockCtx,
    );
    assert.equal(loadedGet.status, 200);
    const loadedBody = (await loadedGet.json()) as {
      context: { jobDescription: string | null };
    };
    assert.equal(loadedBody.context.jobDescription, "Staff Systems Engineer");
  });

  it("handles GET and POST /api/interview-profiles validation, 201 creation, and 20-profile limit", async () => {
    const { d1 } = createTestD1();
    const env = makeEnv(d1);
    setAuthedUser(approvedUser1);

    const emptyList = await handleListInterviewProfiles(
      new Request("https://api.example.com/api/interview-profiles"),
      env,
      mockCtx,
    );
    assert.equal(emptyList.status, 200);
    assert.deepEqual(await emptyList.json(), {
      profiles: [],
      activeProfileId: null,
    });

    const badJson = await handleCreateInterviewProfile(
      rawRequest(
        "POST",
        "https://api.example.com/api/interview-profiles",
        "not-json",
      ),
      env,
      mockCtx,
    );
    assert.equal(badJson.status, 400);
    assert.deepEqual(await badJson.json(), { error: "Invalid JSON" });

    const invalidSchema = await handleCreateInterviewProfile(
      jsonRequest("POST", "https://api.example.com/api/interview-profiles", {
        name: "   ",
      }),
      env,
      mockCtx,
    );
    assert.equal(invalidSchema.status, 400);
    const invalidSchemaBody = (await invalidSchema.json()) as { error: string };
    assert.match(invalidSchemaBody.error, /name:/);

    const createRes = await handleCreateInterviewProfile(
      jsonRequest("POST", "https://api.example.com/api/interview-profiles", {
        name: "Stripe · Staff Backend",
        company: "Stripe",
        stage: "System Design",
        interviewNotes: "Idempotency",
      }),
      env,
      mockCtx,
    );
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as {
      profile: { id: string; name: string; isActive: boolean };
      activeProfileId: string;
    };
    assert.equal(createdBody.profile.name, "Stripe · Staff Backend");
    assert.equal(createdBody.profile.isActive, true);
    assert.equal(createdBody.activeProfileId, createdBody.profile.id);

    const listRes = await handleListInterviewProfiles(
      new Request("https://api.example.com/api/interview-profiles"),
      env,
      mockCtx,
    );
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      profiles: Array<{ id: string }>;
      activeProfileId: string | null;
    };
    assert.equal(listBody.profiles.length, 1);
    assert.equal(listBody.activeProfileId, createdBody.profile.id);

    for (let i = 2; i <= MAX_PROFILES_PER_USER; i++) {
      const res = await handleCreateInterviewProfile(
        jsonRequest("POST", "https://api.example.com/api/interview-profiles", {
          name: `Profile ${i}`,
        }),
        env,
        mockCtx,
      );
      assert.equal(res.status, 201);
    }

    const overflowRes = await handleCreateInterviewProfile(
      jsonRequest("POST", "https://api.example.com/api/interview-profiles", {
        name: "Profile 21",
      }),
      env,
      mockCtx,
    );
    assert.equal(overflowRes.status, 400);
    assert.deepEqual(await overflowRes.json(), {
      error: `You can save up to ${MAX_PROFILES_PER_USER} interview profiles.`,
    });
  });

  it("handles PATCH, POST /activate, and DELETE /api/interview-profiles/:id guards, 404s, and success", async () => {
    const { d1 } = createTestD1();
    const env = makeEnv(d1);
    setAuthedUser(approvedUser1);

    const p1Res = await handleCreateInterviewProfile(
      jsonRequest("POST", "https://api.example.com/api/interview-profiles", {
        name: "Stripe",
        company: "Stripe",
      }),
      env,
      mockCtx,
    );
    const p1 = (
      (await p1Res.json()) as { profile: { id: string; name: string } }
    ).profile;

    const p2Res = await handleCreateInterviewProfile(
      jsonRequest("POST", "https://api.example.com/api/interview-profiles", {
        name: "Cloudflare",
        company: "Cloudflare",
      }),
      env,
      mockCtx,
    );
    const p2 = (
      (await p2Res.json()) as { profile: { id: string; name: string } }
    ).profile;

    // Invalid profile ID -> 400 across all three :id handlers
    const badId = "../etc/passwd";
    for (const res of [
      await handleUpdateInterviewProfile(
        jsonRequest(
          "PATCH",
          `https://api.example.com/api/interview-profiles/${badId}`,
          { name: "Nope" },
        ),
        env,
        mockCtx,
        badId,
      ),
      await handleActivateInterviewProfile(
        new Request(
          `https://api.example.com/api/interview-profiles/${badId}/activate`,
          { method: "POST" },
        ),
        env,
        mockCtx,
        badId,
      ),
      await handleDeleteInterviewProfile(
        new Request(`https://api.example.com/api/interview-profiles/${badId}`, {
          method: "DELETE",
        }),
        env,
        mockCtx,
        badId,
      ),
    ]) {
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: "Invalid profile id" });
    }

    // PATCH invalid JSON and Zod validation errors
    const patchBadJson = await handleUpdateInterviewProfile(
      rawRequest(
        "PATCH",
        `https://api.example.com/api/interview-profiles/${p1.id}`,
        "{bad",
      ),
      env,
      mockCtx,
      p1.id,
    );
    assert.equal(patchBadJson.status, 400);
    assert.deepEqual(await patchBadJson.json(), { error: "Invalid JSON" });

    const patchBadSchema = await handleUpdateInterviewProfile(
      jsonRequest(
        "PATCH",
        `https://api.example.com/api/interview-profiles/${p1.id}`,
        { resumeText: "r".repeat(MAX_RESUME_TEXT_CHARS + 1) },
      ),
      env,
      mockCtx,
      p1.id,
    );
    assert.equal(patchBadSchema.status, 400);
    const patchBadSchemaBody = (await patchBadSchema.json()) as {
      error: string;
    };
    assert.match(patchBadSchemaBody.error, /resumeText:/);

    // Unknown ID -> 404 across all three :id handlers
    const missingId = "nonexistent-profile-id";
    for (const res of [
      await handleUpdateInterviewProfile(
        jsonRequest(
          "PATCH",
          `https://api.example.com/api/interview-profiles/${missingId}`,
          { name: "Missing" },
        ),
        env,
        mockCtx,
        missingId,
      ),
      await handleActivateInterviewProfile(
        new Request(
          `https://api.example.com/api/interview-profiles/${missingId}/activate`,
          { method: "POST" },
        ),
        env,
        mockCtx,
        missingId,
      ),
      await handleDeleteInterviewProfile(
        new Request(
          `https://api.example.com/api/interview-profiles/${missingId}`,
          { method: "DELETE" },
        ),
        env,
        mockCtx,
        missingId,
      ),
    ]) {
      assert.equal(res.status, 404);
      assert.deepEqual(await res.json(), {
        error: "Interview profile not found",
      });
    }

    // Cross-user isolation -> 404 when user-2 targets user-1's profile
    setAuthedUser(approvedUser2);
    const crossUserUpdate = await handleUpdateInterviewProfile(
      jsonRequest(
        "PATCH",
        `https://api.example.com/api/interview-profiles/${p1.id}`,
        { name: "Hijacked" },
      ),
      env,
      mockCtx,
      p1.id,
    );
    assert.equal(crossUserUpdate.status, 404);
    assert.deepEqual(await crossUserUpdate.json(), {
      error: "Interview profile not found",
    });

    // Success paths for PATCH, POST /activate, and DELETE as user-1
    setAuthedUser(approvedUser1);
    const updateRes = await handleUpdateInterviewProfile(
      jsonRequest(
        "PATCH",
        `https://api.example.com/api/interview-profiles/${p1.id}`,
        { stage: "Final Round", interviewNotes: "Distributed locking" },
      ),
      env,
      mockCtx,
      p1.id,
    );
    assert.equal(updateRes.status, 200);
    const updateBody = (await updateRes.json()) as {
      ok: boolean;
      profile: {
        id: string;
        stage: string | null;
        interviewNotes: string | null;
      };
    };
    assert.equal(updateBody.ok, true);
    assert.equal(updateBody.profile.id, p1.id);
    assert.equal(updateBody.profile.stage, "Final Round");
    assert.equal(updateBody.profile.interviewNotes, "Distributed locking");

    const activateRes = await handleActivateInterviewProfile(
      new Request(
        `https://api.example.com/api/interview-profiles/${p1.id}/activate`,
        { method: "POST" },
      ),
      env,
      mockCtx,
      p1.id,
    );
    assert.equal(activateRes.status, 200);
    const activateBody = (await activateRes.json()) as {
      ok: boolean;
      profile: { id: string; isActive: boolean };
      activeProfileId: string;
    };
    assert.equal(activateBody.ok, true);
    assert.equal(activateBody.profile.id, p1.id);
    assert.equal(activateBody.profile.isActive, true);
    assert.equal(activateBody.activeProfileId, p1.id);

    const deleteRes = await handleDeleteInterviewProfile(
      new Request(`https://api.example.com/api/interview-profiles/${p1.id}`, {
        method: "DELETE",
      }),
      env,
      mockCtx,
      p1.id,
    );
    assert.equal(deleteRes.status, 200);
    const deleteBody = (await deleteRes.json()) as {
      ok: boolean;
      deletedId: string;
      activeProfileId: string;
      profiles: Array<{ id: string }>;
    };
    assert.equal(deleteBody.ok, true);
    assert.equal(deleteBody.deletedId, p1.id);
    assert.equal(deleteBody.activeProfileId, p2.id);
    assert.equal(deleteBody.profiles.length, 1);
    assert.equal(deleteBody.profiles[0].id, p2.id);
  });
});
