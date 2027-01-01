/** /api/interview-context & /api/interview-profiles — cloud-synced multi-profile
 *  interview contexts (resume, JD, notes, company, stage) with legacy fallback. */

import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { interviewProfile, userInterviewContext } from "../db/schema";
import type { Env } from "../env";
import { jsonResponse } from "../lib/http";
import { SAFE_RESOURCE_ID_RE } from "../lib/ids";
import {
  authErrorResponse,
  getAuthenticatedUser,
  isAuthed,
} from "../middleware/auth";
import {
  interviewContextPatchSchema,
  interviewProfileCreateSchema,
  interviewProfilePatchSchema,
  MAX_PROFILES_PER_USER,
  type SupportingDocumentInput,
  supportingDocumentsSchema,
} from "../schemas/interview-context";

export type InterviewProfileRow = typeof interviewProfile.$inferSelect;
export type WorkerDb = ReturnType<typeof getDb>;

const DEFAULT_PROFILE_NAME = "Default Profile";
const UNTITLED_PROFILE_NAME = "Untitled Profile";

const EMPTY_CONTEXT = {
  interviewNotes: null as string | null,
  resumeText: null as string | null,
  resumeFileName: null as string | null,
  jobDescription: null as string | null,
  supportingDocs: [] as SupportingDocumentInput[],
  updatedAt: null as Date | null,
};

function parseSupportingDocsJson(
  raw: string | null | undefined,
): SupportingDocumentInput[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    const validated = supportingDocumentsSchema.safeParse(parsed);
    return validated.success ? validated.data : [];
  } catch {
    return [];
  }
}

function serializeSupportingDocs(
  docs: SupportingDocumentInput[] | null | undefined,
): string | null | undefined {
  if (docs === undefined) return undefined;
  if (docs === null || docs.length === 0) return null;
  return JSON.stringify(docs);
}

function formatProfile(row: InterviewProfileRow) {
  return {
    id: row.id,
    name: row.name,
    company: row.company,
    stage: row.stage,
    interviewNotes: row.interviewNotes,
    resumeText: row.resumeText,
    resumeFileName: row.resumeFileName,
    jobDescription: row.jobDescription,
    supportingDocs: parseSupportingDocsJson(row.supportingDocsJson),
    isActive: Boolean(row.isActive),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toLegacyContext(row: InterviewProfileRow | null) {
  if (!row) return EMPTY_CONTEXT;
  return {
    interviewNotes: row.interviewNotes,
    resumeText: row.resumeText,
    resumeFileName: row.resumeFileName,
    jobDescription: row.jobDescription,
    supportingDocs: parseSupportingDocsJson(row.supportingDocsJson),
    updatedAt: row.updatedAt,
  };
}

function normalizeOptionalText(
  value: string | null | undefined,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sortByCreatedDesc(rows: InterviewProfileRow[]): InterviewProfileRow[] {
  return [...rows].sort((a, b) => {
    const aTime =
      a.createdAt instanceof Date ? a.createdAt.getTime() : Number(a.createdAt);
    const bTime =
      b.createdAt instanceof Date ? b.createdAt.getTime() : Number(b.createdAt);
    if (bTime !== aTime) return bTime - aTime;
    return a.id.localeCompare(b.id);
  });
}

function sortByUpdatedDesc(rows: InterviewProfileRow[]): InterviewProfileRow[] {
  return [...rows].sort((a, b) => {
    const aTime =
      a.updatedAt instanceof Date ? a.updatedAt.getTime() : Number(a.updatedAt);
    const bTime =
      b.updatedAt instanceof Date ? b.updatedAt.getTime() : Number(b.updatedAt);
    if (bTime !== aTime) return bTime - aTime;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Loads all interview profiles for a user, lazily migrating any legacy
 * `user_interview_context` row into an active default profile on first read.
 */
export async function ensureUserProfiles(
  db: WorkerDb,
  userId: string,
): Promise<{
  profiles: InterviewProfileRow[];
  activeProfile: InterviewProfileRow | null;
}> {
  let rows = await db
    .select()
    .from(interviewProfile)
    .where(eq(interviewProfile.userId, userId))
    .orderBy(desc(interviewProfile.createdAt));

  if (rows.length === 0) {
    const [legacy] = await db
      .select()
      .from(userInterviewContext)
      .where(eq(userInterviewContext.userId, userId));

    if (legacy) {
      const legacyTimestamp = legacy.updatedAt ?? new Date();
      await db
        .insert(interviewProfile)
        .values({
          id: `legacy-${userId}`,
          userId,
          name: DEFAULT_PROFILE_NAME,
          company: null,
          stage: null,
          interviewNotes: legacy.interviewNotes,
          resumeText: legacy.resumeText,
          resumeFileName: legacy.resumeFileName,
          jobDescription: legacy.jobDescription,
          supportingDocsJson: null,
          isActive: true,
          createdAt: legacyTimestamp,
          updatedAt: legacyTimestamp,
        })
        .onConflictDoNothing();

      rows = await db
        .select()
        .from(interviewProfile)
        .where(eq(interviewProfile.userId, userId))
        .orderBy(desc(interviewProfile.createdAt));
    }
  }

  if (rows.length === 0) {
    return { profiles: [], activeProfile: null };
  }

  let activeProfile = rows.find((r) => Boolean(r.isActive)) ?? null;
  if (!activeProfile) {
    const mostRecent = sortByUpdatedDesc(rows)[0];
    if (mostRecent) {
      await db
        .update(interviewProfile)
        .set({ isActive: true })
        .where(
          and(
            eq(interviewProfile.id, mostRecent.id),
            eq(interviewProfile.userId, userId),
          ),
        );
      rows = rows.map((r) =>
        r.id === mostRecent.id ? { ...r, isActive: true } : r,
      );
      activeProfile = { ...mostRecent, isActive: true };
    }
  }

  return { profiles: sortByCreatedDesc(rows), activeProfile };
}

export async function getActiveUserContext(db: WorkerDb, userId: string) {
  const { activeProfile } = await ensureUserProfiles(db, userId);
  return toLegacyContext(activeProfile);
}

export async function patchActiveUserContext(
  db: WorkerDb,
  userId: string,
  fields: {
    interviewNotes?: string | null;
    resumeText?: string | null;
    resumeFileName?: string | null;
    jobDescription?: string | null;
    supportingDocs?: SupportingDocumentInput[] | null;
  },
) {
  const { activeProfile } = await ensureUserProfiles(db, userId);
  const now = new Date();

  if (activeProfile) {
    const updateSet: Partial<typeof interviewProfile.$inferInsert> = {
      updatedAt: now,
    };
    if (fields.interviewNotes !== undefined) {
      updateSet.interviewNotes = fields.interviewNotes;
    }
    if (fields.resumeText !== undefined) {
      updateSet.resumeText = fields.resumeText;
    }
    if (fields.resumeFileName !== undefined) {
      updateSet.resumeFileName = fields.resumeFileName;
    }
    if (fields.jobDescription !== undefined) {
      updateSet.jobDescription = fields.jobDescription;
    }
    if (fields.supportingDocs !== undefined) {
      updateSet.supportingDocsJson =
        serializeSupportingDocs(fields.supportingDocs) ?? null;
    }

    const [updated] = await db
      .update(interviewProfile)
      .set(updateSet)
      .where(
        and(
          eq(interviewProfile.id, activeProfile.id),
          eq(interviewProfile.userId, userId),
        ),
      )
      .returning();

    return toLegacyContext(updated ?? activeProfile);
  }

  const [created] = await db
    .insert(interviewProfile)
    .values({
      id: crypto.randomUUID(),
      userId,
      name: DEFAULT_PROFILE_NAME,
      company: null,
      stage: null,
      interviewNotes: fields.interviewNotes ?? null,
      resumeText: fields.resumeText ?? null,
      resumeFileName: fields.resumeFileName ?? null,
      jobDescription: fields.jobDescription ?? null,
      supportingDocsJson:
        serializeSupportingDocs(fields.supportingDocs) ?? null,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return toLegacyContext(created ?? null);
}

export async function createUserProfile(
  db: WorkerDb,
  userId: string,
  input: {
    name?: string;
    company?: string | null;
    stage?: string | null;
    interviewNotes?: string | null;
    resumeText?: string | null;
    resumeFileName?: string | null;
    jobDescription?: string | null;
    supportingDocs?: SupportingDocumentInput[] | null;
    isActive?: boolean;
  },
): Promise<
  | { ok: true; profile: InterviewProfileRow; activeProfileId: string }
  | { ok: false; status: number; error: string }
> {
  const { profiles, activeProfile } = await ensureUserProfiles(db, userId);
  if (profiles.length >= MAX_PROFILES_PER_USER) {
    return {
      ok: false,
      status: 400,
      error: `You can save up to ${MAX_PROFILES_PER_USER} interview profiles.`,
    };
  }

  const shouldActivate = input.isActive ?? true;
  const effectiveActive = shouldActivate || profiles.length === 0;
  const now = new Date();

  if (effectiveActive && profiles.length > 0) {
    await db
      .update(interviewProfile)
      .set({ isActive: false })
      .where(eq(interviewProfile.userId, userId));
  }

  const [created] = await db
    .insert(interviewProfile)
    .values({
      id: crypto.randomUUID(),
      userId,
      name: input.name?.trim() || UNTITLED_PROFILE_NAME,
      company: normalizeOptionalText(input.company) ?? null,
      stage: normalizeOptionalText(input.stage) ?? null,
      interviewNotes: input.interviewNotes ?? null,
      resumeText: input.resumeText ?? null,
      resumeFileName: input.resumeFileName ?? null,
      jobDescription: input.jobDescription ?? null,
      supportingDocsJson: serializeSupportingDocs(input.supportingDocs) ?? null,
      isActive: effectiveActive,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const activeProfileId = effectiveActive
    ? created.id
    : (activeProfile?.id ?? created.id);

  return { ok: true, profile: created, activeProfileId };
}

export async function updateUserProfile(
  db: WorkerDb,
  userId: string,
  profileId: string,
  fields: {
    name?: string;
    company?: string | null;
    stage?: string | null;
    interviewNotes?: string | null;
    resumeText?: string | null;
    resumeFileName?: string | null;
    jobDescription?: string | null;
    supportingDocs?: SupportingDocumentInput[] | null;
  },
): Promise<InterviewProfileRow | null> {
  const now = new Date();
  const updateSet: Partial<typeof interviewProfile.$inferInsert> = {
    updatedAt: now,
  };

  if (fields.name !== undefined) {
    updateSet.name = fields.name.trim();
  }
  if (fields.company !== undefined) {
    updateSet.company = normalizeOptionalText(fields.company) ?? null;
  }
  if (fields.stage !== undefined) {
    updateSet.stage = normalizeOptionalText(fields.stage) ?? null;
  }
  if (fields.interviewNotes !== undefined) {
    updateSet.interviewNotes = fields.interviewNotes;
  }
  if (fields.resumeText !== undefined) {
    updateSet.resumeText = fields.resumeText;
  }
  if (fields.resumeFileName !== undefined) {
    updateSet.resumeFileName = fields.resumeFileName;
  }
  if (fields.jobDescription !== undefined) {
    updateSet.jobDescription = fields.jobDescription;
  }
  if (fields.supportingDocs !== undefined) {
    updateSet.supportingDocsJson =
      serializeSupportingDocs(fields.supportingDocs) ?? null;
  }

  const [updated] = await db
    .update(interviewProfile)
    .set(updateSet)
    .where(
      and(
        eq(interviewProfile.id, profileId),
        eq(interviewProfile.userId, userId),
      ),
    )
    .returning();

  return updated ?? null;
}

export async function activateUserProfile(
  db: WorkerDb,
  userId: string,
  profileId: string,
): Promise<InterviewProfileRow | null> {
  const [target] = await db
    .select()
    .from(interviewProfile)
    .where(
      and(
        eq(interviewProfile.id, profileId),
        eq(interviewProfile.userId, userId),
      ),
    );

  if (!target) return null;

  await db
    .update(interviewProfile)
    .set({ isActive: false })
    .where(eq(interviewProfile.userId, userId));

  const [activated] = await db
    .update(interviewProfile)
    .set({ isActive: true })
    .where(
      and(
        eq(interviewProfile.id, profileId),
        eq(interviewProfile.userId, userId),
      ),
    )
    .returning();

  return activated ?? { ...target, isActive: true };
}

export async function deleteUserProfile(
  db: WorkerDb,
  userId: string,
  profileId: string,
): Promise<{
  deletedId: string;
  activeProfileId: string;
  profiles: InterviewProfileRow[];
} | null> {
  const [target] = await db
    .select()
    .from(interviewProfile)
    .where(
      and(
        eq(interviewProfile.id, profileId),
        eq(interviewProfile.userId, userId),
      ),
    );

  if (!target) return null;

  await db
    .delete(interviewProfile)
    .where(
      and(
        eq(interviewProfile.id, profileId),
        eq(interviewProfile.userId, userId),
      ),
    );

  const remaining = await db
    .select()
    .from(interviewProfile)
    .where(eq(interviewProfile.userId, userId))
    .orderBy(desc(interviewProfile.updatedAt));

  if (remaining.length === 0) {
    const now = new Date();
    const [freshDefault] = await db
      .insert(interviewProfile)
      .values({
        id: crypto.randomUUID(),
        userId,
        name: DEFAULT_PROFILE_NAME,
        company: null,
        stage: null,
        interviewNotes: null,
        resumeText: null,
        resumeFileName: null,
        jobDescription: null,
        supportingDocsJson: null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return {
      deletedId: profileId,
      activeProfileId: freshDefault.id,
      profiles: [freshDefault],
    };
  }

  let nextProfiles = remaining;
  let active = remaining.find((r) => Boolean(r.isActive)) ?? null;

  if (target.isActive || !active) {
    const mostRecent = sortByUpdatedDesc(remaining)[0];
    await db
      .update(interviewProfile)
      .set({ isActive: false })
      .where(eq(interviewProfile.userId, userId));
    await db
      .update(interviewProfile)
      .set({ isActive: true })
      .where(
        and(
          eq(interviewProfile.id, mostRecent.id),
          eq(interviewProfile.userId, userId),
        ),
      );
    nextProfiles = remaining.map((r) => ({
      ...r,
      isActive: r.id === mostRecent.id,
    }));
    active = { ...mostRecent, isActive: true };
  }

  return {
    deletedId: profileId,
    activeProfileId: active.id,
    profiles: sortByCreatedDesc(nextProfiles),
  };
}

// ---------------------------------------------------------------------------
// HTTP Route Handlers
// ---------------------------------------------------------------------------

export async function handleGetInterviewContext(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);

  const db = getDb(env);
  const context = await getActiveUserContext(db, auth.id);
  return jsonResponse({ context });
}

export async function handlePatchInterviewContext(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const parsed = interviewContextPatchSchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) =>
        i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message,
      )
      .join("; ");
    return jsonResponse(
      { error: msg || "Invalid interview context payload" },
      400,
    );
  }

  const db = getDb(env);
  const context = await patchActiveUserContext(db, auth.id, parsed.data);
  return jsonResponse({ ok: true, context });
}

export async function handleListInterviewProfiles(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);

  const db = getDb(env);
  const { profiles, activeProfile } = await ensureUserProfiles(db, auth.id);

  return jsonResponse({
    profiles: profiles.map(formatProfile),
    activeProfileId: activeProfile?.id ?? null,
  });
}

export async function handleCreateInterviewProfile(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const parsed = interviewProfileCreateSchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) =>
        i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message,
      )
      .join("; ");
    return jsonResponse(
      { error: msg || "Invalid interview profile payload" },
      400,
    );
  }

  const db = getDb(env);
  const result = await createUserProfile(db, auth.id, parsed.data);
  if (!result.ok) {
    return jsonResponse({ error: result.error }, result.status);
  }

  return jsonResponse(
    {
      profile: formatProfile(result.profile),
      activeProfileId: result.activeProfileId,
    },
    201,
  );
}

export async function handleUpdateInterviewProfile(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  profileId: string,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);

  if (!SAFE_RESOURCE_ID_RE.test(profileId)) {
    return jsonResponse({ error: "Invalid profile id" }, 400);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const parsed = interviewProfilePatchSchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) =>
        i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message,
      )
      .join("; ");
    return jsonResponse(
      { error: msg || "Invalid interview profile payload" },
      400,
    );
  }

  const db = getDb(env);
  const updated = await updateUserProfile(db, auth.id, profileId, parsed.data);
  if (!updated) {
    return jsonResponse({ error: "Interview profile not found" }, 404);
  }

  return jsonResponse({ ok: true, profile: formatProfile(updated) });
}

export async function handleActivateInterviewProfile(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  profileId: string,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);

  if (!SAFE_RESOURCE_ID_RE.test(profileId)) {
    return jsonResponse({ error: "Invalid profile id" }, 400);
  }

  const db = getDb(env);
  const activated = await activateUserProfile(db, auth.id, profileId);
  if (!activated) {
    return jsonResponse({ error: "Interview profile not found" }, 404);
  }

  return jsonResponse({
    ok: true,
    profile: formatProfile(activated),
    activeProfileId: activated.id,
  });
}

export async function handleDeleteInterviewProfile(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  profileId: string,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);

  if (!SAFE_RESOURCE_ID_RE.test(profileId)) {
    return jsonResponse({ error: "Invalid profile id" }, 400);
  }

  const db = getDb(env);
  const result = await deleteUserProfile(db, auth.id, profileId);
  if (!result) {
    return jsonResponse({ error: "Interview profile not found" }, 404);
  }

  return jsonResponse({
    ok: true,
    deletedId: result.deletedId,
    activeProfileId: result.activeProfileId,
    profiles: result.profiles.map(formatProfile),
  });
}
