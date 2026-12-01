/** Audit event listings + activity feed — queried directly from PostHog via HogQL. */

import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import {
  queryPostHogAuditEvents,
  queryPostHogInsights,
} from "../../../lib/posthog-audit";
import { parseLimit, parseAdminQuery, sanitizeSearch } from "../helpers";
import {
  activityQuerySchema,
  auditLogsQuerySchema,
} from "../query-schemas";
import type { AdminDeps } from "../types";

export function auditEndpoints(deps: AdminDeps) {
  const { isAdmin, opts } = deps;
  return {
    adminAuditLogs: createAuthEndpoint(
      "/self-hosted-admin/audit-logs",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const query = parseAdminQuery(url, auditLogsQuerySchema, [
          "limit",
          "cursor",
          "eventType",
          "userId",
          "q",
          "window",
        ]);
        const limit = query.limit ?? parseLimit(null);
        const cursor = query.cursor;
        const eventType = query.eventType;
        const userId = query.userId;
        const q = sanitizeSearch(query.q ?? null);
        const window = query.window ?? "30d";

        const result = await queryPostHogAuditEvents(opts.env, {
          limit,
          cursor,
          eventType,
          userId,
          q: q ?? undefined,
          window,
        });

        return ctx.json({
          events: result.events,
          total: result.total,
          hasMore: result.hasMore,
          nextCursor: result.nextCursor,
          source: result.source,
          configured: result.configured,
          ...(result.error ? { error: result.error } : {}),
        });
      },
    ),

    adminActivity: createAuthEndpoint(
      "/self-hosted-admin/activity",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const query = parseAdminQuery(url, activityQuerySchema, ["limit"]);
        const limit = query.limit ?? parseLimit(null);
        const result = await queryPostHogAuditEvents(opts.env, {
          limit,
          window: "7d",
        });
        return ctx.json({
          events: result.events,
          source: result.source,
          configured: result.configured,
        });
      },
    ),

    adminPostHogInsights: createAuthEndpoint(
      "/self-hosted-admin/posthog/insights",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const rawWindow = url.searchParams.get("window");
        const window: "24h" | "7d" | "30d" =
          rawWindow === "24h" || rawWindow === "30d" ? rawWindow : "7d";
        const insights = await queryPostHogInsights(opts.env, window);
        return ctx.json(insights);
      },
    ),
  };
}
