/** Pure helpers (no closure deps) used across endpoints. */

import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { APIError } from "better-auth/api";
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_QUERY_LEN,
  USAGE_WINDOW_MS,
} from "./constants";
import { usageWindowQuerySchema } from "./query-schemas";

export function getUserAgentStr(headers: Headers | undefined): string | null {
  return headers?.get("user-agent") ?? null;
}

/** Split an array into batches small enough to stay under D1's 100-bind-parameter limit. */
export function chunkArray<T>(items: readonly T[], size = 80): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function parseLimit(raw: string | null): number {
  const n = raw ? Number.parseInt(raw, 10) : DEFAULT_LIMIT;
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

export function parseOffset(raw: string | null): number {
  const n = raw ? Number.parseInt(raw, 10) : 0;
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

/** Parse the `?window=` query param, defaulting to 30d. Throws a BAD_REQUEST
 *  for unknown values so clients learn about typos instead of silently
 *  getting the wrong data. */
export function resolveUsageWindow(raw: string | null): {
  window: string;
  since: Date;
} {
  const windowParsed = usageWindowQuerySchema.safeParse(raw ?? undefined);
  const key = windowParsed.success && windowParsed.data ? windowParsed.data : (raw ?? "30d").trim();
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
  const safe = rawTerm
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
  return sql`${column} LIKE ${`%${safe}%`} ESCAPE '\\'`;
}

function formatZodError(error: import("zod").ZodError): string {
  return error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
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
    throw new APIError("BAD_REQUEST", { message: formatZodError(parsed.error) });
  }
  return parsed.data;
}
