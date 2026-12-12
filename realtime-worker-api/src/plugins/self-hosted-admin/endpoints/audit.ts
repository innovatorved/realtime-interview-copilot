/** Audit event listings + activity feed — queried directly from PostHog via HogQL. */

import { createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import {
  queryPostHogAuditEvents,
  queryPostHogInsights,
} from "../../../lib/posthog-audit";
import { DEFAULT_LIMIT } from "../constants";
import { parseAdminQuery, sanitizeSearch } from "../helpers";
import {
  activityQuerySchema,
  auditLogsQuerySchema,
  posthogInsightsQuerySchema,
} from "../query-schemas";
import type { AdminDeps } from "../types";

export function auditEndpoints(deps: AdminDeps) {
  const { requireAdmin, opts } = deps;
  return {
    adminAuditLogs: createAuthEndpoint(
      "/self-hosted-admin/audit-logs",
      { method: "GET", use: [sessionMiddleware, requireAdmin] },
      async (ctx) => {
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const query = parseAdminQuery(url, auditLogsQuerySchema, [
          "limit",
          "cursor",
          "eventType",
          "userId",
          "q",
          "window",
        ]);
        const limit = query.limit ?? DEFAULT_LIMIT;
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
      { method: "GET", use: [sessionMiddleware, requireAdmin] },
      async (ctx) => {
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const query = parseAdminQuery(url, activityQuerySchema, ["limit"]);
        const limit = query.limit ?? DEFAULT_LIMIT;
        const result = await queryPostHogAuditEvents(opts.env, {
          limit,
          window: "7d",
          includeTotal: false,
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
      { method: "GET", use: [sessionMiddleware, requireAdmin] },
      async (ctx) => {
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const query = parseAdminQuery(url, posthogInsightsQuerySchema, [
          "window",
        ]);
        const insights = await queryPostHogInsights(
          opts.env,
          query.window ?? "7d",
        );
        return ctx.json(insights);
      },
    ),
  };
}
