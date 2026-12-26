/** Session resolution + approval / ban gate.
 *
 *  `getAuthenticatedUser` enforces approved + non-banned. Use it for any
 *  endpoint that costs money or exposes sensitive data.
 *
 *  `getAuthenticatedUserAllowPending` is the lenient variant used only for
 *  support messaging — a pending user can still write to admins. Banned
 *  users are still rejected. */

import { eq } from "drizzle-orm";
import { auth } from "../auth";
import { getDb } from "../db";
import { user as userTable } from "../db/schema";
import type { Env } from "../env";
import { KV, KV_TTL_SECONDS } from "../kv-keys";
import { isEnvAdminEmail } from "../lib/admin-emails";
import { jsonResponse } from "../lib/http";

export type AuthFailureReason = "unauthorized" | "pending_approval" | "banned";

export interface AuthedUser {
  id: string;
  email: string;
  name: string;
}

interface SessionUserLike {
  id: string;
  email: string;
  name: string;
  role?: string | null;
  isApproved?: unknown;
  approved?: unknown;
  isBanned?: unknown;
  banned?: unknown;
}

type SessionLoader = (
  request: Request,
  env: Env,
) => Promise<{ user?: SessionUserLike | null } | null>;

const defaultLoadSession: SessionLoader = (request, env) =>
  auth(env).api.getSession({ headers: request.headers }) as Promise<{
    user?: SessionUserLike | null;
  } | null>;

let loadSession: SessionLoader = defaultLoadSession;

/** @internal Test-only hook for injecting custom session payloads or errors. */
export function _setSessionLoaderForTest(loader?: SessionLoader): void {
  loadSession = loader ?? defaultLoadSession;
}

async function resolveAuthenticatedSession(
  request: Request,
  env: Env,
  options: { requireApproval: boolean },
): Promise<AuthedUser | { error: AuthFailureReason }> {
  let session: { user?: SessionUserLike | null } | null;
  try {
    session = await loadSession(request, env);
  } catch (e) {
    console.warn("[Worker] getSession failed:", e);
    return { error: "unauthorized" };
  }
  if (!session?.user) return { error: "unauthorized" };

  const sessionUser = session.user;
  const userId = sessionUser.id;
  const { requireApproval } = options;

  const hasApprovedFlag =
    sessionUser.isApproved !== undefined || sessionUser.approved !== undefined;
  const hasBannedFlag =
    sessionUser.isBanned !== undefined || sessionUser.banned !== undefined;

  const isEnvAdmin = requireApproval
    ? isEnvAdminEmail(sessionUser.email, env.ADMIN_EMAILS)
    : false;

  let isApproved =
    !requireApproval ||
    Boolean(sessionUser.isApproved) ||
    Boolean(sessionUser.approved) ||
    sessionUser.role === "admin" ||
    isEnvAdmin;
  let isBanned = Boolean(sessionUser.isBanned) || Boolean(sessionUser.banned);

  if (!hasBannedFlag || (requireApproval && !hasApprovedFlag)) {
    try {
      const rows = await getDb(env)
        .select({
          isApproved: userTable.isApproved,
          isBanned: userTable.isBanned,
          role: userTable.role,
        })
        .from(userTable)
        .where(eq(userTable.id, userId))
        .limit(1);
      const flags = rows[0] ?? null;
      if (!hasBannedFlag) {
        isBanned = Boolean(flags?.isBanned);
      }
      if (requireApproval && !hasApprovedFlag) {
        isApproved =
          Boolean(flags?.isApproved) || flags?.role === "admin" || isEnvAdmin;
      }
    } catch (e) {
      console.warn("[Worker] flag lookup failed:", e);
      return { error: "unauthorized" };
    }
  }

  if (isBanned) return { error: "banned" };
  if (requireApproval && !isApproved) return { error: "pending_approval" };

  return {
    id: userId,
    email: sessionUser.email,
    name: sessionUser.name,
  };
}

export async function getAuthenticatedUser(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<AuthedUser | { error: AuthFailureReason }> {
  const result = await resolveAuthenticatedSession(request, env, {
    requireApproval: true,
  });
  if (!isAuthed(result)) return result;

  // KV-backed throttle so lastActiveAt writes happen at most every 5 minutes
  // per user, consistent across isolates — run entirely off the hot path.
  if (env.CONFIG_KV) {
    const kv = env.CONFIG_KV;
    const key = KV.userActivity(result.id);
    ctx.waitUntil(
      (async () => {
        try {
          const seen = await kv.get(key).catch(() => null);
          if (seen) return;
          await kv.put(key, "1", {
            expirationTtl: KV_TTL_SECONDS.userActivity,
          });
          await getDb(env)
            .update(userTable)
            .set({ lastActiveAt: new Date() })
            .where(eq(userTable.id, result.id))
            .execute();
        } catch (e) {
          console.warn("[Worker] activity update failed:", e);
        }
      })(),
    );
  }

  return result;
}

export function authErrorResponse(reason: AuthFailureReason): Response {
  switch (reason) {
    case "banned":
      return jsonResponse(
        { error: "Account suspended", code: "BANNED_USER" },
        403,
      );
    case "pending_approval":
      return jsonResponse(
        { error: "Account pending approval", code: "PENDING_APPROVAL" },
        403,
      );
    default:
      return jsonResponse({ error: "Unauthorized" }, 401);
  }
}

export function isAuthed(
  result: AuthedUser | { error: AuthFailureReason },
): result is AuthedUser {
  return !("error" in result);
}

/** Lenient variant of getAuthenticatedUser that lets pending-approval users
 *  through. This is the *only* auth gate we expose to pending users — used
 *  exclusively for support messaging so a user waiting for approval can
 *  still write to the admin. Banned users are still rejected because they
 *  may be banned for abuse. */
export async function getAuthenticatedUserAllowPending(
  request: Request,
  env: Env,
): Promise<AuthedUser | { error: AuthFailureReason }> {
  return resolveAuthenticatedSession(request, env, {
    requireApproval: false,
  });
}
