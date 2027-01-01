/** Filtered admin query over usage_event for the "important events" UI. */

import {
  APIError,
  createAuthEndpoint,
  sessionMiddleware,
} from "better-auth/api";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { usageEvent } from "../../../db/schema";
import { DEFAULT_LIMIT, IMPORTANT_EVENT_ACTIONS } from "../constants";
import {
  likeEscaped,
  parseAdminQuery,
  sanitizeSearch,
  USAGE_EVENT_BASE_SELECT,
} from "../helpers";
import {
  importantEventsQuerySchema,
  resolveImportantEventActions,
} from "../query-schemas";
import type { AdminDeps } from "../types";

export function importantEventsEndpoints(deps: AdminDeps) {
  const { requireAdmin, opts } = deps;
  return {
    adminImportantEvents: createAuthEndpoint(
      "/self-hosted-admin/important-events",
      { method: "GET", use: [sessionMiddleware, requireAdmin] },
      async (ctx) => {
        const db = opts.getDb();
        const url = new URL(ctx.request?.url ?? "http://localhost");
        const query = parseAdminQuery(url, importantEventsQuerySchema, [
          "limit",
          "offset",
          "userId",
          "status",
          "sessionId",
          "q",
          "start",
          "end",
          "sort",
          "actions",
        ]);
        const limit = query.limit ?? DEFAULT_LIMIT;
        const offset = query.offset ?? 0;
        const userId = query.userId;
        const status = query.status;
        const sessionId = query.sessionId;
        const q = sanitizeSearch(query.q ?? null);
        const startRaw = query.start;
        const endRaw = query.end;
        const sort = query.sort ?? "desc";

        const actions = resolveImportantEventActions(query.actions);
        if (actions.length === 0) {
          throw new APIError("BAD_REQUEST", {
            message: "No valid actions in filter",
          });
        }

        const conditions: ReturnType<typeof eq>[] = [];
        conditions.push(inArray(usageEvent.action, actions as string[]));
        if (userId) conditions.push(eq(usageEvent.userId, userId));
        if (status) conditions.push(eq(usageEvent.status, status));
        if (sessionId) {
          conditions.push(
            likeEscaped(usageEvent.metadata, `"sessionId":"${sessionId}"`),
          );
        }
        if (q) {
          const searchCondition = or(
            likeEscaped(usageEvent.userEmail, q),
            likeEscaped(usageEvent.metadata, q),
            likeEscaped(usageEvent.errorCode, q),
            likeEscaped(usageEvent.model, q),
          );
          if (searchCondition) conditions.push(searchCondition);
        }
        if (startRaw) {
          conditions.push(
            gte(usageEvent.createdAt, new Date(Date.parse(startRaw))),
          );
        }
        if (endRaw) {
          conditions.push(
            lte(usageEvent.createdAt, new Date(Date.parse(endRaw))),
          );
        }

        const where = and(...conditions);
        const orderClause =
          sort === "asc"
            ? asc(usageEvent.createdAt)
            : desc(usageEvent.createdAt);

        const baseSelect = {
          ...USAGE_EVENT_BASE_SELECT,
          metadata: usageEvent.metadata,
        };

        const [rows, perActionRows] = await Promise.all([
          db
            .select(baseSelect)
            .from(usageEvent)
            .where(where)
            .orderBy(orderClause)
            .limit(limit)
            .offset(offset),
          db
            .select({
              action: usageEvent.action,
              events: count(),
              errors:
                sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.status} != 'ok' THEN 1 ELSE 0 END), 0)`.as(
                  "errors",
                ),
            })
            .from(usageEvent)
            .where(where)
            .groupBy(usageEvent.action),
        ]);

        const total = perActionRows.reduce(
          (sum, row) => sum + Number(row.events ?? 0),
          0,
        );

        return ctx.json({
          events: rows,
          total,
          perAction: perActionRows,
          allowedActions: IMPORTANT_EVENT_ACTIONS,
          filters: {
            actions,
            userId: userId ?? null,
            status: status ?? null,
            sessionId: sessionId ?? null,
            q: q ?? null,
            start: startRaw ?? null,
            end: endRaw ?? null,
            sort,
          },
        });
      },
    ),
  };
}
