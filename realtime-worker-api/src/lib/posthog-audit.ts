/**
 * PostHog-backed audit log capture and HogQL query client.
 *
 * Replaces D1 `audit_event` storage so auth/licensing/admin audit logs live
 * exclusively in PostHog (zero D1 write/read load) and are queried on demand
 * by the Admin Console through the Worker Admin API.
 */

import type { Env } from "../env";
import type { AuditEventType } from "../plugins/self-hosted-admin/types";

export const POSTHOG_AUDIT_EVENT_NAME = "audit_event";

export type AuditWindow = "24h" | "7d" | "30d" | "90d" | "all";

export interface AuditEventRecord {
  id: string;
  eventType: string;
  userId: string | null;
  userEmail: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: string | null;
  createdAt: string;
}

export interface AuditCaptureParams {
  eventType: AuditEventType;
  userId?: string | null;
  userEmail?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditQueryParams {
  limit?: number;
  offset?: number;
  eventType?: string;
  userId?: string;
  q?: string;
  window?: AuditWindow;
}

export interface AuditQueryResult {
  events: AuditEventRecord[];
  total: number;
  source: "posthog";
  configured: boolean;
  error?: string;
}

const DEFAULT_INGEST_HOST = "https://eu.i.posthog.com";
const DEFAULT_QUERY_HOST = "https://eu.posthog.com";

/** Escape a string literal for safe interpolation inside single-quoted HogQL strings. */
export function escapeHogQLString(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'");
}

/** Escape `%` and `_` wildcards inside a HogQL `ilike` pattern, then escape string quotes. */
export function escapeHogQLLike(value: string): string {
  const escapedWildcards = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
  return escapedWildcards.replace(/'/g, "\\'");
}

function windowToHogQLClause(window: AuditWindow | undefined): string | null {
  switch (window ?? "30d") {
    case "24h":
      return "timestamp >= now() - INTERVAL 24 HOUR";
    case "7d":
      return "timestamp >= now() - INTERVAL 7 DAY";
    case "30d":
      return "timestamp >= now() - INTERVAL 30 DAY";
    case "90d":
      return "timestamp >= now() - INTERVAL 90 DAY";
    case "all":
      return null;
  }
}

/**
 * Send a single audit event to PostHog Capture API.
 * Never throws and never touches D1.
 */
export async function capturePostHogAuditEvent(
  env: Env | undefined,
  params: AuditCaptureParams,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const apiKey = env?.POSTHOG_API_KEY?.trim();
  if (!apiKey) return false;

  const host = (env?.POSTHOG_HOST?.trim() || DEFAULT_INGEST_HOST).replace(
    /\/+$/,
    "",
  );
  const auditId = crypto.randomUUID();
  const timestamp = new Date().toISOString();
  const metadataStr = params.metadata ? JSON.stringify(params.metadata) : null;

  try {
    const res = await fetchImpl(`${host}/capture/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        event: POSTHOG_AUDIT_EVENT_NAME,
        distinct_id: params.userId || params.userEmail || "system",
        timestamp,
        properties: {
          $process_person_profile: false,
          audit_id: auditId,
          event_type: params.eventType,
          user_id: params.userId ?? null,
          user_email: params.userEmail ?? null,
          ip_address: params.ipAddress ?? null,
          user_agent: params.userAgent ?? null,
          metadata: metadataStr,
          source: "realtime-worker-api",
        },
      }),
    });
    if (!res.ok) {
      console.warn(
        `[PostHogAudit] capture failed with HTTP ${res.status}`,
      );
      return false;
    }
    return true;
  } catch (err) {
    console.warn("[PostHogAudit] capture request error:", err);
    return false;
  }
}

async function runHogQLQuery(
  queryHost: string,
  projectId: string,
  personalApiKey: string,
  hogql: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; results: unknown[][] } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl(
      `${queryHost}/api/projects/${encodeURIComponent(projectId)}/query/`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${personalApiKey}`,
        },
        body: JSON.stringify({
          query: {
            kind: "HogQLQuery",
            query: hogql,
          },
        }),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        error: `PostHog query HTTP ${res.status}${text ? `: ${text.slice(0, 160)}` : ""}`,
      };
    }
    const data = (await res.json()) as { results?: unknown[][] };
    return { ok: true, results: Array.isArray(data.results) ? data.results : [] };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function asNullableString(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  return String(v);
}

/**
 * Query audit events directly from PostHog via HogQL.
 * Returns a structured empty result with `configured: false` if
 * `POSTHOG_PERSONAL_API_KEY` or `POSTHOG_PROJECT_ID` is not set.
 */
export async function queryPostHogAuditEvents(
  env: Env | undefined,
  params: AuditQueryParams = {},
  fetchImpl: typeof fetch = fetch,
): Promise<AuditQueryResult> {
  const personalApiKey = env?.POSTHOG_PERSONAL_API_KEY?.trim();
  const projectId = env?.POSTHOG_PROJECT_ID?.trim();
  if (!personalApiKey || !projectId) {
    return {
      events: [],
      total: 0,
      source: "posthog",
      configured: false,
      error:
        "POSTHOG_PERSONAL_API_KEY secret is not configured on realtime-worker-api.",
    };
  }

  const queryHost = (
    env?.POSTHOG_QUERY_HOST?.trim() || DEFAULT_QUERY_HOST
  ).replace(/\/+$/, "");

  const limit = Math.min(Math.max(Math.trunc(params.limit ?? 50), 1), 100);
  const offset = Math.max(Math.trunc(params.offset ?? 0), 0);

  const clauses: string[] = [`event = '${POSTHOG_AUDIT_EVENT_NAME}'`];
  const windowClause = windowToHogQLClause(params.window);
  if (windowClause) clauses.push(windowClause);

  if (params.eventType) {
    clauses.push(
      `properties.event_type = '${escapeHogQLString(params.eventType)}'`,
    );
  }
  if (params.userId) {
    clauses.push(`properties.user_id = '${escapeHogQLString(params.userId)}'`);
  }
  if (params.q && params.q.trim().length > 0) {
    const pattern = `%${escapeHogQLLike(params.q.trim())}%`;
    clauses.push(
      `(ilike(coalesce(toString(properties.user_email), ''), '${pattern}') OR ilike(coalesce(toString(properties.ip_address), ''), '${pattern}'))`,
    );
  }

  const whereSql = clauses.join(" AND ");

  const listQuery = [
    "SELECT",
    "  coalesce(toString(properties.audit_id), toString(uuid)) AS id,",
    "  coalesce(toString(properties.event_type), 'admin_action') AS event_type,",
    "  properties.user_id AS user_id,",
    "  properties.user_email AS user_email,",
    "  properties.ip_address AS ip_address,",
    "  properties.user_agent AS user_agent,",
    "  properties.metadata AS metadata,",
    "  timestamp",
    "FROM events",
    `WHERE ${whereSql}`,
    "ORDER BY timestamp DESC",
    `LIMIT ${limit} OFFSET ${offset}`,
  ].join("\n");

  const countQuery = `SELECT count() FROM events WHERE ${whereSql}`;

  const [listRes, countRes] = await Promise.all([
    runHogQLQuery(queryHost, projectId, personalApiKey, listQuery, fetchImpl),
    runHogQLQuery(queryHost, projectId, personalApiKey, countQuery, fetchImpl),
  ]);

  if (!listRes.ok) {
    return {
      events: [],
      total: 0,
      source: "posthog",
      configured: true,
      error: listRes.error,
    };
  }

  const events: AuditEventRecord[] = listRes.results.map((row) => ({
    id: asNullableString(row[0]) ?? crypto.randomUUID(),
    eventType: asNullableString(row[1]) ?? "admin_action",
    userId: asNullableString(row[2]),
    userEmail: asNullableString(row[3]),
    ipAddress: asNullableString(row[4]),
    userAgent: asNullableString(row[5]),
    metadata: asNullableString(row[6]),
    createdAt: asNullableString(row[7]) ?? new Date().toISOString(),
  }));

  const total =
    countRes.ok && countRes.results.length > 0
      ? Number(countRes.results[0]?.[0] ?? events.length)
      : events.length;

  return {
    events,
    total: Number.isFinite(total) ? total : events.length,
    source: "posthog",
    configured: true,
  };
}

/**
 * Lightweight count of PostHog audit events over the last N days.
 * Returns 0 immediately if PostHog query credentials are not configured.
 */
export async function countPostHogAuditEvents(
  env: Env | undefined,
  windowDays = 30,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const personalApiKey = env?.POSTHOG_PERSONAL_API_KEY?.trim();
  const projectId = env?.POSTHOG_PROJECT_ID?.trim();
  if (!personalApiKey || !projectId) return 0;

  const queryHost = (
    env?.POSTHOG_QUERY_HOST?.trim() || DEFAULT_QUERY_HOST
  ).replace(/\/+$/, "");
  const days = Math.min(Math.max(Math.trunc(windowDays), 1), 365);
  const countQuery = `SELECT count() FROM events WHERE event = '${POSTHOG_AUDIT_EVENT_NAME}' AND timestamp >= now() - INTERVAL ${days} DAY`;
  const res = await runHogQLQuery(
    queryHost,
    projectId,
    personalApiKey,
    countQuery,
    fetchImpl,
  );
  if (!res.ok || res.results.length === 0) return 0;
  const n = Number(res.results[0]?.[0] ?? 0);
  return Number.isFinite(n) ? n : 0;
}
