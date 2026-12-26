/** Better Auth session listing + revocation. */

import { createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { and, count, desc, eq, or } from "drizzle-orm";
import { session, user } from "../../../db/schema";
import { DEFAULT_LIMIT } from "../constants";
import { likeEscaped, parseAdminQuery, sanitizeSearch } from "../helpers";
import { listSessionsQuerySchema } from "../query-schemas";
import { revokeAllSessionsSchema, revokeSessionSchema } from "../schemas";
import type { AdminDeps } from "../types";

export function sessionEndpoints(deps: AdminDeps) {
  const { requireAdmin, opts, recordAudit } = deps;
  return {
    adminListSessions: createAuthEndpoint(
      "/self-hosted-admin/list-sessions",
      { method: "GET", use: [sessionMiddleware, requireAdmin] },
      async (ctx) => {
        const db = opts.getDb();
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const query = parseAdminQuery(url, listSessionsQuerySchema, [
          "limit",
          "offset",
          "q",
        ]);
        const limit = query.limit ?? DEFAULT_LIMIT;
        const offset = query.offset ?? 0;
        const q = sanitizeSearch(query.q ?? null);

        const baseSelect = {
          id: session.id,
          userId: session.userId,
          expiresAt: session.expiresAt,
          createdAt: session.createdAt,
          ipAddress: session.ipAddress,
          userAgent: session.userAgent,
          userEmail: user.email,
          userName: user.name,
        };

        const conditions: ReturnType<typeof eq>[] = [];
        if (q) {
          const searchCondition = or(
            likeEscaped(user.email, q),
            likeEscaped(user.name, q),
          );
          if (searchCondition) conditions.push(searchCondition);
        }
        const where = conditions.length > 0 ? and(...conditions) : undefined;

        const baseQuery = db
          .select(baseSelect)
          .from(session)
          .innerJoin(user, eq(session.userId, user.id));

        const [rows, [{ total }]] = await Promise.all([
          where
            ? baseQuery
                .where(where)
                .orderBy(desc(session.updatedAt))
                .limit(limit)
                .offset(offset)
            : baseQuery
                .orderBy(desc(session.updatedAt))
                .limit(limit)
                .offset(offset),
          where
            ? db
                .select({ total: count() })
                .from(session)
                .innerJoin(user, eq(session.userId, user.id))
                .where(where)
            : db.select({ total: count() }).from(session),
        ]);
        return ctx.json({ sessions: rows, total });
      },
    ),

    adminRevokeSession: createAuthEndpoint(
      "/self-hosted-admin/revoke-session",
      {
        method: "POST",
        use: [sessionMiddleware, requireAdmin],
        body: revokeSessionSchema,
      },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        const db = opts.getDb();
        const { sessionId } = ctx.body;
        await db.delete(session).where(eq(session.id, sessionId));
        await recordAudit({
          eventType: "session_revoked",
          metadata: { sessionId, adminEmail },
        });
        return ctx.json({ ok: true });
      },
    ),

    adminRevokeAllSessions: createAuthEndpoint(
      "/self-hosted-admin/revoke-all-sessions",
      {
        method: "POST",
        use: [sessionMiddleware, requireAdmin],
        body: revokeAllSessionsSchema,
      },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        const db = opts.getDb();
        const { userId } = ctx.body;
        await db.delete(session).where(eq(session.userId, userId));
        await recordAudit({
          eventType: "sessions_revoked_all",
          userId,
          metadata: { adminEmail },
        });
        return ctx.json({ ok: true });
      },
    ),
  };
}
