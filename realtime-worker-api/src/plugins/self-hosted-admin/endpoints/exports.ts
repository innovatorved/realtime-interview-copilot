/** System-level stats export (CSV + JSON). */

import { and, count, eq, gte, sql } from "drizzle-orm";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import {
  auditEvent,
  savedNote,
  securityEvent,
  session,
  user,
  userInterviewContext,
} from "../../../db/schema";
import type { AdminDeps } from "../types";

export function exportsEndpoints(deps: AdminDeps) {
  const { isAdmin, opts } = deps;
  return {
    adminExportStats: createAuthEndpoint(
      "/self-hosted-admin/export-stats",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        const db = opts.getDb();
        const now = new Date();
        const dayAgo = new Date(now.getTime() - 86_400_000);
        const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
        const monthAgo = new Date(now.getTime() - 30 * 86_400_000);

        const [
          [userStats],
          [{ activeSessions }],
          [{ totalNotes }],
          [{ totalInterviewContexts }],
          [{ totalAuditEvents }],
          [securityStats],
        ] = await Promise.all([
          db
            .select({
              totalUsers: count(),
              newUsers24h: sql<number>`COALESCE(SUM(CASE WHEN ${gte(user.createdAt, dayAgo)} THEN 1 ELSE 0 END), 0)`,
              newUsersWeek: sql<number>`COALESCE(SUM(CASE WHEN ${gte(user.createdAt, weekAgo)} THEN 1 ELSE 0 END), 0)`,
              newUsersMonth: sql<number>`COALESCE(SUM(CASE WHEN ${gte(user.createdAt, monthAgo)} THEN 1 ELSE 0 END), 0)`,
              pendingApproval: sql<number>`COALESCE(SUM(CASE WHEN ${and(eq(user.isApproved, false), eq(user.isBanned, false))} THEN 1 ELSE 0 END), 0)`,
              bannedUsers: sql<number>`COALESCE(SUM(CASE WHEN ${eq(user.isBanned, true)} THEN 1 ELSE 0 END), 0)`,
            })
            .from(user),
          db.select({ activeSessions: count() }).from(session).where(gte(session.expiresAt, now)),
          db.select({ totalNotes: count() }).from(savedNote),
          db.select({ totalInterviewContexts: count() }).from(userInterviewContext),
          db.select({ totalAuditEvents: count() }).from(auditEvent),
          db
            .select({
              securityBlocks24h: sql<number>`COALESCE(SUM(CASE WHEN ${gte(securityEvent.createdAt, dayAgo)} THEN 1 ELSE 0 END), 0)`,
              securityBlocksWeek: count(),
            })
            .from(securityEvent)
            .where(gte(securityEvent.createdAt, weekAgo)),
        ]);

        const totalUsers = Number(userStats?.totalUsers ?? 0);
        const newUsers24h = Number(userStats?.newUsers24h ?? 0);
        const newUsersWeek = Number(userStats?.newUsersWeek ?? 0);
        const newUsersMonth = Number(userStats?.newUsersMonth ?? 0);
        const pendingApproval = Number(userStats?.pendingApproval ?? 0);
        const bannedUsers = Number(userStats?.bannedUsers ?? 0);
        const securityBlocks24h = Number(securityStats?.securityBlocks24h ?? 0);
        const securityBlocksWeek = Number(securityStats?.securityBlocksWeek ?? 0);

        const csvLines = [
          "metric,value",
          `total_users,${totalUsers}`,
          `new_users_24h,${newUsers24h}`,
          `new_users_week,${newUsersWeek}`,
          `new_users_month,${newUsersMonth}`,
          `pending_approval,${pendingApproval}`,
          `banned_users,${bannedUsers}`,
          `active_sessions,${activeSessions}`,
          `total_notes,${totalNotes}`,
          `total_interview_contexts,${totalInterviewContexts}`,
          `total_audit_events,${totalAuditEvents}`,
          `security_blocks_24h,${securityBlocks24h}`,
          `security_blocks_week,${securityBlocksWeek}`,
          `exported_at,${now.toISOString()}`,
        ];

        return ctx.json({
          stats: {
            totalUsers,
            newUsers24h,
            newUsersWeek,
            newUsersMonth,
            pendingApproval,
            bannedUsers,
            activeSessions,
            totalNotes,
            totalInterviewContexts,
            totalAuditEvents,
            securityBlocks24h,
            securityBlocksWeek,
          },
          csv: csvLines.join("\n"),
          exportedAt: now.toISOString(),
        });
      },
    ),
  };
}
