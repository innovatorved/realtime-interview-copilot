/** Pure helpers (no closure deps) used across endpoints. */

import { APIError } from "better-auth/api";
import { type AnyColumn, count, eq, gte, type SQL, sql } from "drizzle-orm";
import { usageEvent, user } from "../../db/schema";
import { chunkArray, escapeLikePattern } from "../../lib/collections";
import { MAX_QUERY_LEN, USAGE_WINDOW_MS } from "./constants";

export { chunkArray };

export function getUserAgentStr(headers: Headers | undefined): string | null {
  const ua = headers?.get("user-agent");
  return ua ? ua.slice(0, 500) : null;
}

/** Parse the `?window=` query param, defaulting to 30d. Throws a BAD_REQUEST
 *  for unknown values so clients learn about typos instead of silently
 *  getting the wrong data. */
export function resolveUsageWindow(raw: string | null): {
  window: string;
  since: Date;
} {
  const key = (raw ?? "30d").trim() || "30d";
  const ms = USAGE_WINDOW_MS[key];
  if (!ms) {
    throw new APIError("BAD_REQUEST", {
      message: "window must be one of 1h, 24h, 7d, 30d, 90d",
    });
  }
  return { window: key, since: new Date(Date.now() - ms) };
}

export function sanitizeSearch(q: string | null): string | null {
  if (q === null || q === undefined) return null;
  const t = q.trim();
  if (t.length === 0) return null;
  return t.slice(0, MAX_QUERY_LEN);
}

/** SQLite LIKE with explicit ESCAPE '\\' so literal `%` and `_` in search queries do not act as wildcards or fail to match. */
export function likeEscaped(column: AnyColumn, rawTerm: string): SQL {
  const safe = escapeLikePattern(rawTerm);
  return sql`${column} LIKE ${`%${safe}%`} ESCAPE '\\'`;
}

function formatZodError(error: import("zod").ZodError): string {
  return error.issues
    .map((i) => `${i.path.join(".")}: ${i.message}`)
    .join("; ");
}

/** Parse and validate admin GET query params with Zod. Throws BAD_REQUEST on failure. */
export function parseAdminQuery<T extends import("zod").ZodTypeAny>(
  url: URL,
  schema: T,
  fields: readonly string[],
): import("zod").infer<T> {
  const input: Record<string, string | undefined> = {};
  for (const field of fields) {
    const raw = url.searchParams.get(field);
    input[field] = raw === null || raw === "" ? undefined : raw;
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new APIError("BAD_REQUEST", {
      message: formatZodError(parsed.error),
    });
  }
  return parsed.data;
}

/** Shared 13-column projection for admin usage_event listings (omits metadata by default). */
export const USAGE_EVENT_BASE_SELECT = {
  id: usageEvent.id,
  userId: usageEvent.userId,
  userEmail: usageEvent.userEmail,
  action: usageEvent.action,
  flag: usageEvent.flag,
  model: usageEvent.model,
  promptChars: usageEvent.promptChars,
  responseChars: usageEvent.responseChars,
  durationMs: usageEvent.durationMs,
  status: usageEvent.status,
  errorCode: usageEvent.errorCode,
  ipAddress: usageEvent.ipAddress,
  createdAt: usageEvent.createdAt,
};

/** Shared conditional user count expressions for admin overview and export queries. */
export function buildUserStatsSelect(dayAgo: Date, weekAgo: Date) {
  return {
    totalUsers: count(),
    pendingApproval:
      sql<number>`COALESCE(SUM(CASE WHEN COALESCE(${user.isApproved}, 0) = 0 AND COALESCE(${user.isBanned}, 0) = 0 THEN 1 ELSE 0 END), 0)`.as(
        "pendingApproval",
      ),
    bannedUsers:
      sql<number>`COALESCE(SUM(CASE WHEN ${eq(user.isBanned, true)} THEN 1 ELSE 0 END), 0)`.as(
        "bannedUsers",
      ),
    newUsers24h:
      sql<number>`COALESCE(SUM(CASE WHEN ${gte(user.createdAt, dayAgo)} THEN 1 ELSE 0 END), 0)`.as(
        "newUsers24h",
      ),
    newUsersWeek:
      sql<number>`COALESCE(SUM(CASE WHEN ${gte(user.createdAt, weekAgo)} THEN 1 ELSE 0 END), 0)`.as(
        "newUsersWeek",
      ),
  };
}
