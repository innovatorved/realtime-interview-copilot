/** /api/interview-context & /api/interview-profiles — cloud-synced multi-profile
 *  interview contexts (resume, JD, notes, company, stage) with legacy fallback. */

import { and, desc, eq } from "drizzle-orm";
import type { z } from "zod";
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
  updatedAt: null as Date | null,
};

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

interface OptionalContextFields {
  interviewNotes?: string | null;
  resumeText?: string | null;
  resumeFileName?: string | null;
  jobDescription?: string | null;
}

const CONTEXT_FIELD_KEYS = [
  "interviewNotes",
  "resumeText",
  "resumeFileName",
  "jobDescription",
] as const;

function assignOptionalContextFields(
  target: Partial<typeof interviewProfile.$inferInsert>,
  fields: OptionalContextFields,
): void {
  for (const key of CONTEXT_FIELD_KEYS) {
    if (fields[key] !== undefined) target[key] = fields[key];
  }
}

function ownedProfileWhere(userId: string, profileId: string) {
  return and(
    eq(interviewProfile.id, profileId),
    eq(interviewProfile.userId, userId),
  );
}

function sortByTimestampDesc(
  rows: InterviewProfileRow[],
  field: "createdAt" | "updatedAt",
): InterviewProfileRow[] {
  return [...rows].sort((a, b) => {
    const aTime =
      a[field] instanceof Date ? a[field].getTime() : Number(a[field]);
    const bTime =
      b[field] instanceof Date ? b[field].getTime() : Number(b[field]);
    return bTime !== aTime ? bTime - aTime : a.id.localeCompare(b.id);
  });
}

async function findOwnedProfile(
  db: WorkerDb,
  userId: string,
  profileId: string,
): Promise<InterviewProfileRow | null> {
  const [target] = await db
    .select()
    .from(interviewProfile)
    .where(ownedProfileWhere(userId, profileId));
  return target ?? null;
}

async function updateOwnedProfile(
  db: WorkerDb,
  userId: string,
  profileId: string,
  updateSet: Partial<typeof interviewProfile.$inferInsert>,
): Promise<InterviewProfileRow | null> {
  const [updated] = await db
    .update(interviewProfile)
    .set(updateSet)
    .where(ownedProfileWhere(userId, profileId))
    .returning();
  return updated ?? null;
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
    const mostRecent = sortByTimestampDesc(rows, "updatedAt")[0];
    if (mostRecent) {
      await updateOwnedProfile(db, userId, mostRecent.id, { isActive: true });
      rows = rows.map((r) =>
        r.id === mostRecent.id ? { ...r, isActive: true } : r,
      );
      activeProfile = { ...mostRecent, isActive: true };
    }
  }

  return { profiles: sortByTimestampDesc(rows, "createdAt"), activeProfile };
}

export async function getActiveUserContext(db: WorkerDb, userId: string) {
  const { activeProfile } = await ensureUserProfiles(db, userId);
  return toLegacyContext(activeProfile);
}

export async function patchActiveUserContext(
  db: WorkerDb,
  userId: string,
  fields: OptionalContextFields,
) {
  const { activeProfile } = await ensureUserProfiles(db, userId);
  const now = new Date();

  if (activeProfile) {
    const updateSet: Partial<typeof interviewProfile.$inferInsert> = {
      updatedAt: now,
    };
    assignOptionalContextFields(updateSet, fields);

    const updated = await updateOwnedProfile(
      db,
      userId,
      activeProfile.id,
      updateSet,
    );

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
  input: OptionalContextFields & {
    name?: string;
    company?: string | null;
    stage?: string | null;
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
  fields: OptionalContextFields & {
    name?: string;
    company?: string | null;
    stage?: string | null;
  },
): Promise<InterviewProfileRow | null> {
  const updateSet: Partial<typeof interviewProfile.$inferInsert> = {
    updatedAt: new Date(),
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
  assignOptionalContextFields(updateSet, fields);

  return updateOwnedProfile(db, userId, profileId, updateSet);
}

export async function activateUserProfile(
  db: WorkerDb,
  userId: string,
  profileId: string,
): Promise<InterviewProfileRow | null> {
  const target = await findOwnedProfile(db, userId, profileId);
  if (!target) return null;

  await db
    .update(interviewProfile)
    .set({ isActive: false })
    .where(eq(interviewProfile.userId, userId));

  const activated = await updateOwnedProfile(db, userId, profileId, {
    isActive: true,
  });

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
  const target = await findOwnedProfile(db, userId, profileId);
  if (!target) return null;

  await db.delete(interviewProfile).where(ownedProfileWhere(userId, profileId));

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
    const mostRecent = sortByTimestampDesc(remaining, "updatedAt")[0];
    await db
      .update(interviewProfile)
      .set({ isActive: false })
      .where(eq(interviewProfile.userId, userId));
    await updateOwnedProfile(db, userId, mostRecent.id, { isActive: true });
    nextProfiles = remaining.map((r) => ({
      ...r,
      isActive: r.id === mostRecent.id,
    }));
    active = { ...mostRecent, isActive: true };
  }

  return {
    deletedId: profileId,
    activeProfileId: active.id,
    profiles: sortByTimestampDesc(nextProfiles, "createdAt"),
  };
}

// ---------------------------------------------------------------------------
// HTTP Route Helpers & Handlers
// ---------------------------------------------------------------------------

async function requireAuthenticatedUser(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) {
    return { ok: false, response: authErrorResponse(auth.error) };
  }
  return { ok: true, userId: auth.id };
}

async function requireAuthedProfileRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  profileId: string,
): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
  const auth = await requireAuthenticatedUser(request, env, ctx);
  if (!auth.ok) return auth;

  if (!SAFE_RESOURCE_ID_RE.test(profileId)) {
    return {
      ok: false,
      response: jsonResponse({ error: "Invalid profile id" }, 400),
    };
  }
  return auth;
}

function profileNotFoundResponse(): Response {
  return jsonResponse({ error: "Interview profile not found" }, 404);
}

async function parseJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  fallbackMessage: string,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return {
      ok: false,
      response: jsonResponse({ error: "Invalid JSON" }, 400),
    };
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) =>
        i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message,
      )
      .join("; ");
    return {
      ok: false,
      response: jsonResponse({ error: msg || fallbackMessage }, 400),
    };
  }

  return { ok: true, data: parsed.data };
}

export async function handleGetInterviewContext(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await requireAuthenticatedUser(request, env, ctx);
  if (!auth.ok) return auth.response;

  const db = getDb(env);
  const context = await getActiveUserContext(db, auth.userId);
  return jsonResponse({ context });
}

export async function handlePatchInterviewContext(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await requireAuthenticatedUser(request, env, ctx);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(
    request,
    interviewContextPatchSchema,
    "Invalid interview context payload",
  );
  if (!parsed.ok) return parsed.response;

  const db = getDb(env);
  const context = await patchActiveUserContext(db, auth.userId, parsed.data);
  return jsonResponse({ ok: true, context });
}

export async function handleListInterviewProfiles(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await requireAuthenticatedUser(request, env, ctx);
  if (!auth.ok) return auth.response;

  const db = getDb(env);
  const { profiles, activeProfile } = await ensureUserProfiles(db, auth.userId);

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
  const auth = await requireAuthenticatedUser(request, env, ctx);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(
    request,
    interviewProfileCreateSchema,
    "Invalid interview profile payload",
  );
  if (!parsed.ok) return parsed.response;

  const db = getDb(env);
  const result = await createUserProfile(db, auth.userId, parsed.data);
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
  const auth = await requireAuthedProfileRequest(request, env, ctx, profileId);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(
    request,
    interviewProfilePatchSchema,
    "Invalid interview profile payload",
  );
  if (!parsed.ok) return parsed.response;

  const db = getDb(env);
  const updated = await updateUserProfile(
    db,
    auth.userId,
    profileId,
    parsed.data,
  );
  if (!updated) return profileNotFoundResponse();

  return jsonResponse({ ok: true, profile: formatProfile(updated) });
}

export async function handleActivateInterviewProfile(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  profileId: string,
): Promise<Response> {
  const auth = await requireAuthedProfileRequest(request, env, ctx, profileId);
  if (!auth.ok) return auth.response;

  const db = getDb(env);
  const activated = await activateUserProfile(db, auth.userId, profileId);
  if (!activated) return profileNotFoundResponse();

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
  const auth = await requireAuthedProfileRequest(request, env, ctx, profileId);
  if (!auth.ok) return auth.response;

  const db = getDb(env);
  const result = await deleteUserProfile(db, auth.userId, profileId);
  if (!result) return profileNotFoundResponse();

  return jsonResponse({
    ok: true,
    deletedId: result.deletedId,
    activeProfileId: result.activeProfileId,
    profiles: result.profiles.map(formatProfile),
  });
}
