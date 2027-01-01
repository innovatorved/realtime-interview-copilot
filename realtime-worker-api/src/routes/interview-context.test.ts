import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { getDb } from "../db";
import { interviewProfile, userInterviewContext } from "../db/schema";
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
  getActiveUserContext,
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
  const supportingDocsMigrationSql = readFileSync(
    resolve(
      process.cwd(),
      "drizzle/0022_add_interview_profile_supporting_docs.sql",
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

  return { sqlite, d1, db: getDb({ DB: d1 }) };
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
});
