/** Identity (admin/me + app-config) + control-plane overview & health endpoints. */

import { and, count, desc, eq, gte, isNull } from "drizzle-orm";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import {
  auditEvent,
  liveSession,
  securityEvent,
  session,
  user,
} from "../../../db/schema";
import adminCfg from "../../../config.json";
import { getByokUsage30d } from "../../../usage";
import type { AdminDeps } from "../types";

const LIVE_SESSION_STALE_MS = 2 * 60 * 60_000;

export function dashboardEndpoints(deps: AdminDeps) {
  const { isAdmin, opts } = deps;
  return {
    adminAppConfig: createAuthEndpoint(
      "/self-hosted-admin/app-config",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        return ctx.json(adminCfg);
      },
    ),

    adminMe: createAuthEndpoint(
      "/self-hosted-admin/me",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        const u = ctx.context.session.user;
        if (!(await isAdmin(u.email)))
          throw new APIError("FORBIDDEN", { message: "Not an admin" });
        return ctx.json({ admin: true, email: u.email, name: u.name });
      },
    ),

    adminOverview: createAuthEndpoint(
      "/self-hosted-admin/overview",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        const db = opts.getDb();
        const now = new Date();
        const dayAgo = new Date(now.getTime() - 86_400_000);
        const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
        const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);
        const liveStaleCutoff = new Date(now.getTime() - LIVE_SESSION_STALE_MS);

        const [
          [{ totalUsers }],
          [{ approvedUsers }],
          [{ pendingApproval }],
          [{ bannedUsers }],
          [{ newUsers24h }],
          [{ newUsersWeek }],
          [{ activeSessions }],
          [{ activeLiveSessions }],
          [{ totalAuditEvents }],
          [{ securityBlocks24h }],
          pendingUsers,
          byokUsage,
        ] = await Promise.all([
          db.select({ totalUsers: count() }).from(user),
          db.select({ approvedUsers: count() }).from(user).where(eq(user.isApproved, true)),
          db
            .select({ pendingApproval: count() })
            .from(user)
            .where(and(eq(user.isApproved, false), eq(user.isBanned, false))),
          db.select({ bannedUsers: count() }).from(user).where(eq(user.isBanned, true)),
          db.select({ newUsers24h: count() }).from(user).where(gte(user.createdAt, dayAgo)),
          db.select({ newUsersWeek: count() }).from(user).where(gte(user.createdAt, weekAgo)),
          db.select({ activeSessions: count() }).from(session).where(gte(session.expiresAt, now)),
          db
            .select({ activeLiveSessions: count() })
            .from(liveSession)
            .where(
              and(
                isNull(liveSession.endedAt),
                gte(liveSession.lastSeenAt, liveStaleCutoff),
              ),
            ),
          db.select({ totalAuditEvents: count() }).from(auditEvent),
          db
            .select({ securityBlocks24h: count() })
            .from(securityEvent)
            .where(gte(securityEvent.createdAt, dayAgo)),
          db
            .select({
              id: user.id,
              name: user.name,
              email: user.email,
              createdAt: user.createdAt,
            })
            .from(user)
            .where(and(eq(user.isApproved, false), eq(user.isBanned, false)))
            .orderBy(desc(user.createdAt))
            .limit(8),
          getByokUsage30d(db, thirtyDaysAgo).catch(() => ({
            completions30d: 0,
            sttSessions30d: 0,
            audioSeconds30d: 0,
            errorEvents30d: 0,
            llmSplit: { openai: 0, openaiCompatible: 0 },
            sttSplit: { openai: 0, deepgram: 0 },
            topModels: [],
            topHosts: [],
          })),
        ]);

        return ctx.json({
          stats: {
            totalUsers,
            approvedUsers,
            pendingApproval,
            bannedUsers,
            newUsers24h,
            newUsersWeek,
            activeSessions,
            activeLiveSessions,
            totalAuditEvents,
            securityBlocks24h,
          },
          pendingUsers,
          runtime: {
            keyMode: "byok_local" as const,
            byokUsage,
          },
        });
      },
    ),

    adminChartSignups: createAuthEndpoint(
      "/self-hosted-admin/chart-signups",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        const weeks = 8;
        const now = new Date();
        const weekMs = 7 * 86_400_000;
        const startTs = new Date(
          Date.UTC(
            now.getUTCFullYear(),
            now.getUTCMonth(),
            now.getUTCDate(),
          ),
        );
        startTs.setUTCDate(startTs.getUTCDate() - weeks * 7);
        const startEpoch = Math.floor(startTs.getTime() / 1000);
        const weekSecs = 7 * 24 * 60 * 60;

        const rawResult = await opts.d1
          .prepare(`SELECT createdAt FROM user WHERE createdAt >= ?1`)
          .bind(startEpoch)
          .all<{ createdAt: number }>();

        const counts = new Array<number>(weeks).fill(0);
        for (const row of rawResult.results) {
          const bucket = Math.floor((row.createdAt - startEpoch) / weekSecs);
          if (bucket >= 0 && bucket < weeks) {
            counts[bucket] += 1;
          }
        }

        const points: { weekStart: string; count: number }[] = [];
        for (let i = 0; i < weeks; i++) {
          const ws = new Date(startTs.getTime() + i * weekMs);
          points.push({
            weekStart: ws.toISOString().split("T")[0],
            count: counts[i],
          });
        }
        return ctx.json({ chart: points }, {
          headers: { "Cache-Control": "no-store" },
        });
      },
    ),

    adminHealth: createAuthEndpoint(
      "/self-hosted-admin/health",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        const db = opts.getDb();
        const now = new Date();

        const checks: Record<string, { ok: boolean; latencyMs: number; error?: string }> = {};

        const dbStart = Date.now();
        try {
          await db.select({ n: count() }).from(user);
          checks.database = { ok: true, latencyMs: Date.now() - dbStart };
        } catch (e) {
          checks.database = {
            ok: false,
            latencyMs: Date.now() - dbStart,
            error: e instanceof Error ? e.message : String(e),
          };
        }

        const allOk = Object.values(checks).every((c) => c.ok);

        return ctx.json({
          status: allOk ? "healthy" : "degraded",
          timestamp: now.toISOString(),
          keyMode: "byok_local" as const,
          checks,
        });
      },
    ),
  };
}
