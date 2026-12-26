/** /api/notes — list, create, delete. Notes are private to the user. */

import { and, count, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { savedNote } from "../db/schema";
import type { Env } from "../env";
import { escapeLikePattern } from "../lib/collections";
import { jsonResponse } from "../lib/http";
import { SAFE_RESOURCE_ID_RE } from "../lib/ids";
import {
  authErrorResponse,
  getAuthenticatedUser,
  isAuthed,
} from "../middleware/auth";

const MAX_NOTE_CONTENT_CHARS = 50_000;
const MAX_NOTE_TAG_CHARS = 100;

export async function handleGetNotes(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);
  const user = auth;

  const db = getDb(env);
  const rawPage = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
  const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "20", 10);
  const page =
    Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(10_000, rawPage) : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(50, rawLimit) : 20;
  const search = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
  const tag = (url.searchParams.get("tag") ?? "").trim().slice(0, 64);
  const offset = (page - 1) * limit;

  const conditions = [eq(savedNote.userId, user.id)];
  if (search) {
    const escaped = escapeLikePattern(search);
    conditions.push(
      sql`${savedNote.content} LIKE ${`%${escaped}%`} ESCAPE '\\'`,
    );
  }
  if (tag) {
    conditions.push(eq(savedNote.tag, tag));
  }

  const whereClause =
    conditions.length === 1 ? conditions[0] : and(...conditions);

  const [notes, totalResult] = await Promise.all([
    db
      .select()
      .from(savedNote)
      .where(whereClause)
      .orderBy(desc(savedNote.createdAt))
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(savedNote).where(whereClause),
  ]);

  const total = totalResult[0]?.total ?? 0;

  return jsonResponse({
    notes,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
}

export async function handleCreateNote(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);
  const user = auth;

  let body: { content?: unknown; tag?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  if (body === null || typeof body !== "object") {
    return jsonResponse({ error: "Invalid body" }, 400);
  }

  const rawContent = typeof body.content === "string" ? body.content : "";
  const content = rawContent.trim();
  if (!content) return jsonResponse({ error: "content is required" }, 400);
  if (content.length > MAX_NOTE_CONTENT_CHARS) {
    return jsonResponse(
      { error: `content exceeds ${MAX_NOTE_CONTENT_CHARS} characters` },
      413,
    );
  }

  let tag = "Copilot";
  if (body.tag !== undefined) {
    if (typeof body.tag !== "string") {
      return jsonResponse({ error: "tag must be a string" }, 400);
    }
    const trimmed = body.tag.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_NOTE_TAG_CHARS) {
      return jsonResponse(
        { error: `tag must be 1..${MAX_NOTE_TAG_CHARS} characters` },
        400,
      );
    }
    tag = trimmed;
  }

  const db = getDb(env);
  const id = crypto.randomUUID();
  const now = new Date();

  const note = {
    id,
    userId: user.id,
    content,
    tag,
    createdAt: now,
  };

  await db.insert(savedNote).values(note);

  return jsonResponse({ note }, 201);
}

export async function handleDeleteNote(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  noteId: string,
): Promise<Response> {
  const auth = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(auth)) return authErrorResponse(auth.error);
  const user = auth;

  if (!SAFE_RESOURCE_ID_RE.test(noteId)) {
    return jsonResponse({ error: "Invalid note id" }, 400);
  }

  const db = getDb(env);
  await db
    .delete(savedNote)
    .where(and(eq(savedNote.id, noteId), eq(savedNote.userId, user.id)));

  return jsonResponse({ success: true });
}
