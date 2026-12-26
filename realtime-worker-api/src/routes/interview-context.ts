/** /api/interview-context — per-user resume, JD, and interview notes. */

import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { userInterviewContext } from "../db/schema";
import type { Env } from "../env";
import { jsonResponse } from "../lib/http";
import {
  authErrorResponse,
  getAuthenticatedUser,
  isAuthed,
} from "../middleware/auth";
import { interviewContextPatchSchema } from "../schemas/interview-context";

const EMPTY_CONTEXT = {
  interviewNotes: null as string | null,
  resumeText: null as string | null,
  resumeFileName: null as string | null,
  jobDescription: null as string | null,
  updatedAt: null as Date | null,
};

export async function handleGetInterviewContext(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);

  const db = getDb(env);
  const [row] = await db
    .select()
    .from(userInterviewContext)
    .where(eq(userInterviewContext.userId, auth.id));

  return jsonResponse({
    context: row
      ? {
          interviewNotes: row.interviewNotes,
          resumeText: row.resumeText,
          resumeFileName: row.resumeFileName,
          jobDescription: row.jobDescription,
          updatedAt: row.updatedAt,
        }
      : EMPTY_CONTEXT,
  });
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
  const now = new Date();
  const fields = parsed.data;

  const updateSet: Partial<typeof userInterviewContext.$inferInsert> = {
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

  const [saved] = await db
    .insert(userInterviewContext)
    .values({
      userId: auth.id,
      interviewNotes: fields.interviewNotes ?? null,
      resumeText: fields.resumeText ?? null,
      resumeFileName: fields.resumeFileName ?? null,
      jobDescription: fields.jobDescription ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: userInterviewContext.userId,
      set: updateSet,
    })
    .returning({
      interviewNotes: userInterviewContext.interviewNotes,
      resumeText: userInterviewContext.resumeText,
      resumeFileName: userInterviewContext.resumeFileName,
      jobDescription: userInterviewContext.jobDescription,
      updatedAt: userInterviewContext.updatedAt,
    });

  return jsonResponse({ ok: true, context: saved ?? EMPTY_CONTEXT });
}
