/** User CRUD, listing, bulk operations, and export. */

import {
  APIError,
  createAuthEndpoint,
  sessionMiddleware,
} from "better-auth/api";
import { and, count, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import {
  account,
  savedNote,
  session,
  user,
  userInterviewContext,
} from "../../../db/schema";
import { escapeCsvCell } from "../../../lib/collections";
import {
  queryPostHogAuditEvents,
  queryPostHogUserProfile,
} from "../../../lib/posthog-audit";
import { getUsagePerModel, getUserUsageSummary } from "../../../usage";
import { DEFAULT_LIMIT } from "../constants";
import {
  chunkArray,
  likeEscaped,
  parseAdminQuery,
  sanitizeSearch,
} from "../helpers";
import {
  listUsersQuerySchema,
  requiredUserIdQuerySchema,
} from "../query-schemas";
import {
  bulkApproveSchema,
  bulkBanSchema,
  bulkUserIdsSchema,
  deleteUserSchema,
  updateUserSchema,
} from "../schemas";
import type { AdminDeps } from "../types";

export function userEndpoints(deps: AdminDeps) {
  const { requireAdmin, opts, recordAudit } = deps;
  return {
    adminListUsers: createAuthEndpoint(
      "/self-hosted-admin/list-users",
      { method: "GET", use: [sessionMiddleware, requireAdmin] },
      async (ctx) => {
        const db = opts.getDb();
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const query = parseAdminQuery(url, listUsersQuerySchema, [
          "limit",
          "offset",
          "q",
          "filter",
        ]);
        const limit = query.limit ?? DEFAULT_LIMIT;
        const offset = query.offset ?? 0;
        const q = sanitizeSearch(query.q ?? null);
        const filter = query.filter;

        const baseSelect = {
          id: user.id,
          name: user.name,
          email: user.email,
          emailVerified: user.emailVerified,
          role: user.role,
          isApproved: user.isApproved,
          isBanned: user.isBanned,
          banReason: user.banReason,
          lastActiveAt: user.lastActiveAt,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        };

        const conditions: ReturnType<typeof sql>[] = [];
        if (q) {
          const searchCondition = or(
            likeEscaped(user.email, q),
            likeEscaped(user.name, q),
          );
          if (searchCondition) conditions.push(searchCondition);
        }
        if (filter === "pending") {
          conditions.push(
            sql`COALESCE(${user.isApproved}, 0) = 0`,
            sql`COALESCE(${user.isBanned}, 0) = 0`,
          );
        }
        if (filter === "banned") conditions.push(eq(user.isBanned, true));
        if (filter === "approved") {
          conditions.push(
            eq(user.isApproved, true),
            sql`COALESCE(${user.isBanned}, 0) = 0`,
          );
        }

        const where = conditions.length > 0 ? and(...conditions) : undefined;

        const [users, [{ total }]] = await Promise.all([
          where
            ? db
                .select(baseSelect)
                .from(user)
                .where(where)
                .orderBy(desc(user.createdAt))
                .limit(limit)
                .offset(offset)
            : db
                .select(baseSelect)
                .from(user)
                .orderBy(desc(user.createdAt))
                .limit(limit)
                .offset(offset),
          where
            ? db.select({ total: count() }).from(user).where(where)
            : db.select({ total: count() }).from(user),
        ]);

        return ctx.json({ users, total });
      },
    ),

    adminUpdateUser: createAuthEndpoint(
      "/self-hosted-admin/update-user",
      {
        method: "POST",
        use: [sessionMiddleware, requireAdmin],
        body: updateUserSchema,
      },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        const db = opts.getDb();
        const { userId, isApproved, isBanned, banReason } = ctx.body;
        if (
          userId === ctx.context.session.user.id &&
          (isBanned === true || isApproved === false)
        ) {
          throw new APIError("BAD_REQUEST", {
            message: "Cannot ban or revoke approval on your own account",
          });
        }

        const [existing] = await db
          .select({ id: user.id, email: user.email })
          .from(user)
          .where(eq(user.id, userId));
        if (!existing)
          throw new APIError("NOT_FOUND", { message: "User not found" });

        const updates: Record<string, unknown> = { updatedAt: new Date() };
        if (isApproved !== undefined) updates.isApproved = isApproved;
        if (isBanned !== undefined) {
          updates.isBanned = isBanned;
          if (isBanned && banReason) updates.banReason = banReason;
          if (!isBanned) updates.banReason = null;
        }

        if (isBanned === true) {
          await db.batch([
            db.update(user).set(updates).where(eq(user.id, userId)),
            db.delete(session).where(eq(session.userId, userId)),
          ]);
        } else {
          await db.update(user).set(updates).where(eq(user.id, userId));
        }

        if (isApproved !== undefined) {
          await recordAudit({
            eventType: isApproved ? "user_approved" : "user_approval_revoked",
            userId,
            userEmail: existing.email,
            metadata: { adminEmail },
          });
        }
        if (isBanned !== undefined) {
          await recordAudit({
            eventType: isBanned ? "user_banned" : "user_unbanned",
            userId,
            userEmail: existing.email,
            metadata: { adminEmail, reason: isBanned ? banReason : undefined },
          });
        }
        return ctx.json({ ok: true });
      },
    ),

    adminDeleteUser: createAuthEndpoint(
      "/self-hosted-admin/delete-user",
      {
        method: "POST",
        use: [sessionMiddleware, requireAdmin],
        body: deleteUserSchema,
      },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        const db = opts.getDb();
        const { userId } = ctx.body;
        if (userId === ctx.context.session.user.id)
          throw new APIError("BAD_REQUEST", {
            message: "Cannot delete your own account",
          });

        const [existing] = await db
          .select({ id: user.id, email: user.email })
          .from(user)
          .where(eq(user.id, userId));
        if (!existing)
          throw new APIError("NOT_FOUND", { message: "User not found" });

        await db.batch([
          db.delete(savedNote).where(eq(savedNote.userId, userId)),
          db
            .delete(userInterviewContext)
            .where(eq(userInterviewContext.userId, userId)),
          db.delete(session).where(eq(session.userId, userId)),
          db.delete(account).where(eq(account.userId, userId)),
          db.delete(user).where(eq(user.id, userId)),
        ]);
        await recordAudit({
          eventType: "user_deleted",
          userId,
          userEmail: existing.email,
          metadata: { adminEmail },
        });
        return ctx.json({ ok: true });
      },
    ),

    adminGetUser: createAuthEndpoint(
      "/self-hosted-admin/get-user",
      { method: "GET", use: [sessionMiddleware, requireAdmin] },
      async (ctx) => {
        const db = opts.getDb();
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const { userId } = parseAdminQuery(url, requiredUserIdQuerySchema, [
          "userId",
        ]);

        const [targetUser] = await db
          .select()
          .from(user)
          .where(eq(user.id, userId));
        if (!targetUser)
          throw new APIError("NOT_FOUND", { message: "User not found" });

        const now = Date.now();
        const usageSince = new Date(now - 30 * 86_400_000);

        const [sessions, recentAudit, usageSummary, perModel, posthogProfile] =
          await Promise.all([
            db
              .select({
                id: session.id,
                expiresAt: session.expiresAt,
                createdAt: session.createdAt,
                ipAddress: session.ipAddress,
                userAgent: session.userAgent,
              })
              .from(session)
              .where(
                and(
                  eq(session.userId, userId),
                  gte(session.expiresAt, new Date(now)),
                ),
              )
              .orderBy(desc(session.createdAt))
              .limit(10),
            queryPostHogAuditEvents(opts.env, {
              userId,
              limit: 20,
              window: "90d",
              includeTotal: false,
            })
              .then((r) => r.events)
              .catch(() => []),
            getUserUsageSummary(db, userId, usageSince).catch((e) => {
              console.warn("[admin] usage summary failed", e);
              return {
                totals: {
                  events: 0,
                  completions: 0,
                  sttSessions: 0,
                  promptChars: 0,
                  responseChars: 0,
                  durationMs: 0,
                  audioSeconds: 0,
                  errors: 0,
                },
                perAction: [],
                providerSplit: {
                  llm: { openai: 0, openaiCompatible: 0 },
                  stt: { openai: 0, deepgram: 0 },
                },
                perModel: [],
              };
            }),
            getUsagePerModel(db, usageSince, userId).catch((e) => {
              console.warn("[admin] usage perModel failed", e);
              return [];
            }),
            queryPostHogUserProfile(opts.env, userId, targetUser.email).catch(
              () => null,
            ),
          ]);

        return ctx.json({
          user: targetUser,
          sessions,
          activeLiveSessions: 0,
          recentAuditEvents: recentAudit,
          posthog: posthogProfile,
          usage: {
            window: "30d",
            since: usageSince.toISOString(),
            totals: usageSummary.totals,
            perAction: usageSummary.perAction,
            perModel,
          },
        });
      },
    ),

    adminExportUsers: createAuthEndpoint(
      "/self-hosted-admin/export-users",
      { method: "GET", use: [sessionMiddleware, requireAdmin] },
      async (ctx) => {
        const db = opts.getDb();

        const rows = await db
          .select({
            id: user.id,
            name: user.name,
            email: user.email,
            isApproved: user.isApproved,
            isBanned: user.isBanned,
            createdAt: user.createdAt,
            lastActiveAt: user.lastActiveAt,
          })
          .from(user)
          .orderBy(desc(user.createdAt))
          .limit(10_000);

        const csvHeader =
          "id,name,email,isApproved,isBanned,createdAt,lastActiveAt";
        const csvRows = rows.map((r) => {
          return `${escapeCsvCell(r.id)},${escapeCsvCell(r.name, true)},${escapeCsvCell(r.email)},${r.isApproved ?? false},${r.isBanned ?? false},${r.createdAt?.toISOString() ?? ""},${r.lastActiveAt?.toISOString() ?? ""}`;
        });

        return ctx.json({
          csv: [csvHeader, ...csvRows].join("\n"),
          total: rows.length,
        });
      },
    ),

    adminBulkApprove: createAuthEndpoint(
      "/self-hosted-admin/bulk-approve",
      {
        method: "POST",
        use: [sessionMiddleware, requireAdmin],
        body: bulkApproveSchema,
      },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        const db = opts.getDb();
        const userIds = Array.from(new Set(ctx.body.userIds));
        const { approve } = ctx.body;
        if (!approve && userIds.includes(ctx.context.session.user.id)) {
          throw new APIError("BAD_REQUEST", {
            message: "Cannot revoke approval on your own account",
          });
        }

        const now = new Date();
        const chunks = chunkArray(userIds);
        const stmts = chunks.map((chunk) =>
          db
            .update(user)
            .set({ isApproved: approve, updatedAt: now })
            .where(inArray(user.id, chunk)),
        );
        await db.batch(stmts as [(typeof stmts)[number], ...typeof stmts]);

        await recordAudit({
          eventType: approve ? "user_approved" : "user_approval_revoked",
          userEmail: adminEmail,
          metadata: {
            action: "bulk_approve",
            userIds,
            approve,
            count: userIds.length,
          },
        });

        return ctx.json({ ok: true, affected: userIds.length });
      },
    ),

    adminBulkBan: createAuthEndpoint(
      "/self-hosted-admin/bulk-ban",
      {
        method: "POST",
        use: [sessionMiddleware, requireAdmin],
        body: bulkBanSchema,
      },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        const db = opts.getDb();
        const userIds = Array.from(new Set(ctx.body.userIds));
        const { ban, banReason } = ctx.body;
        if (ban && userIds.includes(ctx.context.session.user.id)) {
          throw new APIError("BAD_REQUEST", {
            message: "Cannot ban your own account",
          });
        }

        const updates: Record<string, unknown> = {
          isBanned: ban,
          updatedAt: new Date(),
        };
        if (ban && banReason) updates.banReason = banReason;
        if (!ban) updates.banReason = null;

        const chunks = chunkArray(userIds);
        const stmts = [
          ...chunks.map((chunk) =>
            db.update(user).set(updates).where(inArray(user.id, chunk)),
          ),
          ...(ban
            ? chunks.map((chunk) =>
                db.delete(session).where(inArray(session.userId, chunk)),
              )
            : []),
        ];
        await db.batch(stmts as [(typeof stmts)[number], ...typeof stmts]);

        await recordAudit({
          eventType: ban ? "user_banned" : "user_unbanned",
          userEmail: adminEmail,
          metadata: {
            action: "bulk_ban",
            userIds,
            ban,
            banReason,
            count: userIds.length,
          },
        });

        return ctx.json({ ok: true, affected: userIds.length });
      },
    ),

    adminBulkDelete: createAuthEndpoint(
      "/self-hosted-admin/bulk-delete",
      {
        method: "POST",
        use: [sessionMiddleware, requireAdmin],
        body: bulkUserIdsSchema,
      },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        const db = opts.getDb();
        const userIds = Array.from(new Set(ctx.body.userIds));

        const selfId = ctx.context.session.user.id;
        if (userIds.includes(selfId))
          throw new APIError("BAD_REQUEST", {
            message: "Cannot delete your own account",
          });

        const chunks = chunkArray(userIds);
        const stmts = [
          ...chunks.flatMap((chunk) => [
            db.delete(savedNote).where(inArray(savedNote.userId, chunk)),
            db
              .delete(userInterviewContext)
              .where(inArray(userInterviewContext.userId, chunk)),
            db.delete(session).where(inArray(session.userId, chunk)),
            db.delete(account).where(inArray(account.userId, chunk)),
          ]),
          ...chunks.map((chunk) =>
            db.delete(user).where(inArray(user.id, chunk)),
          ),
        ];
        await db.batch(stmts as [(typeof stmts)[number], ...typeof stmts]);

        await recordAudit({
          eventType: "user_deleted",
          userEmail: adminEmail,
          metadata: { action: "bulk_delete", userIds, count: userIds.length },
        });

        return ctx.json({ ok: true, affected: userIds.length });
      },
    ),
  };
}
