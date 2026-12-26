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
  /** Keyset pagination cursor: "<isoTimestamp>|<uuid>" from previous response's `nextCursor`. */
  cursor?: string;
  eventType?: string;
  userId?: string;
  q?: string;
  window?: AuditWindow;
  includeTotal?: boolean;
}

export interface AuditQueryResult {
  events: AuditEventRecord[];
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
  source: "posthog";
  configured: boolean;
  error?: string;
}

const DEFAULT_INGEST_HOST = "https://eu.i.posthog.com";
const DEFAULT_QUERY_HOST = "https://eu.posthog.com";
const POSTHOG_FETCH_TIMEOUT_MS = 8000;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?$/;

function resolvePostHogQueryConfig(env: Env | undefined): {
  personalApiKey: string | null;
  projectId: string | null;
  queryHost: string;
  missingError: string | null;
} {
  const personalApiKey = env?.POSTHOG_PERSONAL_API_KEY?.trim() || null;
  const projectId = env?.POSTHOG_PROJECT_ID?.trim() || null;
  const queryHost = (
    env?.POSTHOG_QUERY_HOST?.trim() || DEFAULT_QUERY_HOST
  ).replace(/\/+$/, "");
  const missing: string[] = [];
  if (!personalApiKey) missing.push("POSTHOG_PERSONAL_API_KEY");
  if (!projectId) missing.push("POSTHOG_PROJECT_ID");
  const missingError =
    missing.length > 0
      ? `${missing.join(" and ")} not configured on realtime-worker-api.`
      : null;
  return { personalApiKey, projectId, queryHost, missingError };
}

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

/** Escape a string literal for safe interpolation inside single-quoted HogQL strings. */
export function escapeHogQLString(value: string): string {
  return stripControlChars(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/** Escape `%` and `_` wildcards inside a HogQL `ilike` pattern, then escape string quotes. */
export function escapeHogQLLike(value: string): string {
  const escapedWildcards = stripControlChars(value)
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
      signal: AbortSignal.timeout(POSTHOG_FETCH_TIMEOUT_MS),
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
      console.warn(`[PostHogAudit] capture failed with HTTP ${res.status}`);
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
  refresh: "blocking" | "force_blocking" = "blocking",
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
        signal: AbortSignal.timeout(POSTHOG_FETCH_TIMEOUT_MS),
        body: JSON.stringify({
          refresh,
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
    return {
      ok: true,
      results: Array.isArray(data.results) ? data.results : [],
    };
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
  const { personalApiKey, projectId, queryHost, missingError } =
    resolvePostHogQueryConfig(env);
  if (!personalApiKey || !projectId) {
    return {
      events: [],
      total: 0,
      hasMore: false,
      nextCursor: null,
      source: "posthog",
      configured: false,
      error: missingError ?? undefined,
    };
  }

  const limit = Math.min(Math.max(Math.trunc(params.limit ?? 50), 1), 100);

  const baseClauses: string[] = [`event = '${POSTHOG_AUDIT_EVENT_NAME}'`];
  const windowClause = windowToHogQLClause(params.window);
  if (windowClause) baseClauses.push(windowClause);

  if (params.eventType) {
    baseClauses.push(
      `properties.event_type = '${escapeHogQLString(params.eventType)}'`,
    );
  }
  if (params.userId) {
    baseClauses.push(
      `properties.user_id = '${escapeHogQLString(params.userId)}'`,
    );
  }
  if (params.q && params.q.trim().length > 0) {
    const pattern = `%${escapeHogQLLike(params.q.trim())}%`;
    baseClauses.push(
      `(ilike(coalesce(toString(properties.user_email), ''), '${pattern}') OR ilike(coalesce(toString(properties.ip_address), ''), '${pattern}'))`,
    );
  }

  const countWhereSql = baseClauses.join(" AND ");
  const listClauses = [...baseClauses];

  // Keyset pagination cursor: "<timestamp>|<uuid>" (PostHog-recommended approach
  // since OFFSET is unsupported on Personal API Key HogQL queries).
  if (params.cursor && params.cursor.trim().length > 0) {
    const [rawTs, rawUuid] = params.cursor.trim().split("|");
    if (rawTs && ISO_TIMESTAMP_RE.test(rawTs)) {
      const safeTs = escapeHogQLString(rawTs);
      if (rawUuid && rawUuid.length > 0) {
        const safeUuid = escapeHogQLString(rawUuid);
        listClauses.push(
          `(timestamp < parseDateTimeBestEffort('${safeTs}') OR (timestamp = parseDateTimeBestEffort('${safeTs}') AND toString(uuid) < '${safeUuid}'))`,
        );
      } else {
        listClauses.push(`timestamp < parseDateTimeBestEffort('${safeTs}')`);
      }
    }
  }

  const listWhereSql = listClauses.join(" AND ");

  // Fetch limit + 1 rows to determine `hasMore` accurately without OFFSET.
  const listQuery = [
    "SELECT",
    "  coalesce(toString(properties.audit_id), toString(uuid)) AS id,",
    "  coalesce(toString(properties.event_type), 'admin_action') AS event_type,",
    "  properties.user_id AS user_id,",
    "  properties.user_email AS user_email,",
    "  properties.ip_address AS ip_address,",
    "  properties.user_agent AS user_agent,",
    "  properties.metadata AS metadata,",
    "  timestamp,",
    "  toString(uuid) AS ph_uuid",
    "FROM events",
    `WHERE ${listWhereSql}`,
    "ORDER BY timestamp DESC, toString(uuid) DESC",
    `LIMIT ${limit + 1}`,
  ].join("\n");

  const wantTotal = params.includeTotal !== false;
  const countQuery = `SELECT count() FROM events WHERE ${countWhereSql}`;

  const [listRes, countRes] = await Promise.all([
    runHogQLQuery(
      queryHost,
      projectId,
      personalApiKey,
      listQuery,
      fetchImpl,
      "force_blocking",
    ),
    wantTotal
      ? runHogQLQuery(
          queryHost,
          projectId,
          personalApiKey,
          countQuery,
          fetchImpl,
          "force_blocking",
        )
      : Promise.resolve({ ok: false as const, error: "skipped" }),
  ]);

  if (!listRes.ok) {
    return {
      events: [],
      total: 0,
      hasMore: false,
      nextCursor: null,
      source: "posthog",
      configured: true,
      error: listRes.error,
    };
  }

  const hasMore = listRes.results.length > limit;
  const pageRows = hasMore ? listRes.results.slice(0, limit) : listRes.results;

  const events: AuditEventRecord[] = pageRows.map((row) => ({
    id: asNullableString(row[0]) ?? crypto.randomUUID(),
    eventType: asNullableString(row[1]) ?? "admin_action",
    userId: asNullableString(row[2]),
    userEmail: asNullableString(row[3]),
    ipAddress: asNullableString(row[4]),
    userAgent: asNullableString(row[5]),
    metadata: asNullableString(row[6]),
    createdAt: asNullableString(row[7]) ?? new Date().toISOString(),
  }));

  const lastRow = hasMore ? pageRows[pageRows.length - 1] : null;
  const lastTs = lastRow ? asNullableString(lastRow[7]) : null;
  const lastUuid = lastRow ? asNullableString(lastRow[8]) : null;
  const nextCursor =
    hasMore && lastTs ? (lastUuid ? `${lastTs}|${lastUuid}` : lastTs) : null;

  const parsedTotal =
    countRes.ok && countRes.results.length > 0
      ? Number(countRes.results[0]?.[0] ?? events.length)
      : events.length;
  const total = Number.isFinite(parsedTotal)
    ? Math.max(parsedTotal, events.length)
    : events.length;

  return {
    events,
    total,
    hasMore,
    nextCursor,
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
  const { personalApiKey, projectId, queryHost } =
    resolvePostHogQueryConfig(env);
  if (!personalApiKey || !projectId) return 0;
  const days = Math.min(Math.max(Math.trunc(windowDays), 1), 365);
  const countQuery = `SELECT count() FROM events WHERE event = '${POSTHOG_AUDIT_EVENT_NAME}' AND timestamp >= now() - INTERVAL ${days} DAY`;
  const res = await runHogQLQuery(
    queryHost,
    projectId,
    personalApiKey,
    countQuery,
    fetchImpl,
    "blocking",
  );
  if (!res.ok || res.results.length === 0) return 0;
  const n = Number(res.results[0]?.[0] ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export interface PostHogInsightsResult {
  configured: boolean;
  window: "24h" | "7d" | "30d";
  projectId: string | null;
  projectUrl: string | null;
  summary: {
    dau24h: number;
    wau7d: number;
    appOpens: number;
    aiGenerations: number;
    exceptions: number;
    totalEvents: number;
    activeAppUsers: number;
    usersWithLlmKey: number;
    usersWithSttKey: number;
  };
  funnel: {
    opened: number;
    keySaved: number;
    connectionTested: number;
    usedFeature: number;
    completed: number;
  };
  connectionTests: {
    provider: string;
    total: number;
    passed: number;
    failed: number;
    avgLatencyMs: number;
  }[];
  aiObservability: {
    provider: string;
    model: string;
    count: number;
    errors: number;
    avgLatencySec: number;
  }[];
  versions: {
    version: string;
    platform: string;
    users: number;
    opens: number;
  }[];
  topEvents: {
    event: string;
    count: number;
    users: number;
  }[];
  recentExceptions: {
    timestamp: string;
    distinctId: string;
    message: string;
    version: string | null;
    platform: string | null;
  }[];
  error?: string;
}

/**
 * Query live PostHog product telemetry (DAU/WAU, version adoption, top events,
 * and recent exceptions) via HogQL for the Admin Overview dashboard.
 */
export async function queryPostHogInsights(
  env: Env | undefined,
  window: "24h" | "7d" | "30d" = "7d",
  fetchImpl: typeof fetch = fetch,
): Promise<PostHogInsightsResult> {
  const { personalApiKey, projectId, queryHost, missingError } =
    resolvePostHogQueryConfig(env);
  const projectUrl = projectId ? `${queryHost}/project/${projectId}` : null;

  const empty: PostHogInsightsResult = {
    configured: false,
    window,
    projectId,
    projectUrl,
    summary: {
      dau24h: 0,
      wau7d: 0,
      appOpens: 0,
      aiGenerations: 0,
      exceptions: 0,
      totalEvents: 0,
      activeAppUsers: 0,
      usersWithLlmKey: 0,
      usersWithSttKey: 0,
    },
    funnel: {
      opened: 0,
      keySaved: 0,
      connectionTested: 0,
      usedFeature: 0,
      completed: 0,
    },
    connectionTests: [],
    aiObservability: [],
    versions: [],
    topEvents: [],
    recentExceptions: [],
  };

  if (!personalApiKey || !projectId) {
    return {
      ...empty,
      error: missingError ?? undefined,
    };
  }

  const intervalSql =
    window === "24h"
      ? "INTERVAL 24 HOUR"
      : window === "30d"
        ? "INTERVAL 30 DAY"
        : "INTERVAL 7 DAY";

  const summarySql = [
    "SELECT",
    "  uniqIf(distinct_id, timestamp >= now() - INTERVAL 24 HOUR) AS dau24h,",
    "  uniqIf(distinct_id, timestamp >= now() - INTERVAL 7 DAY) AS wau7d,",
    `  countIf(event = 'app_opened' AND timestamp >= now() - ${intervalSql}) AS app_opens,`,
    `  countIf(event = '$ai_generation' AND timestamp >= now() - ${intervalSql}) AS ai_gens,`,
    `  countIf(event = '$exception' AND timestamp >= now() - ${intervalSql}) AS exceptions,`,
    `  countIf(timestamp >= now() - ${intervalSql}) AS total_events,`,
    `  uniqIf(distinct_id, event = 'app_opened' AND timestamp >= now() - ${intervalSql}) AS opened_users,`,
    `  uniqIf(distinct_id, event = 'app_opened' AND toString(properties.has_llm_key) = 'true' AND timestamp >= now() - ${intervalSql}) AS llm_ready_users,`,
    `  uniqIf(distinct_id, event = 'app_opened' AND toString(properties.has_stt_key) = 'true' AND timestamp >= now() - ${intervalSql}) AS stt_ready_users,`,
    `  uniqIf(distinct_id, event = 'byok_key_saved' AND timestamp >= now() - ${intervalSql}) AS key_saved_users,`,
    `  uniqIf(distinct_id, event = 'byok_connection_tested' AND timestamp >= now() - ${intervalSql}) AS conn_tested_users,`,
    `  uniqIf(distinct_id, event IN ('recording_started', 'question_asked', 'ask_mic_finished', 'stt_session_finished') AND timestamp >= now() - ${intervalSql}) AS used_feature_users,`,
    `  uniqIf(distinct_id, event IN ('completion_finished', '$ai_generation') AND timestamp >= now() - ${intervalSql}) AS completed_users`,
    "FROM events",
    `WHERE timestamp >= now() - ${window === "30d" ? "INTERVAL 30 DAY" : "INTERVAL 7 DAY"}`,
  ].join("\n");

  const connectionTestsSql = [
    "SELECT",
    "  coalesce(nullIf(toString(properties.provider), ''), 'unknown') AS prov,",
    "  count() AS total,",
    "  countIf(toString(properties.ok) = 'true') AS passed,",
    "  countIf(toString(properties.ok) != 'true') AS failed,",
    "  round(avgOrNull(toFloat64OrNull(toString(properties.latency_ms)))) AS avg_ms",
    "FROM events",
    `WHERE event = 'byok_connection_tested' AND timestamp >= now() - ${intervalSql}`,
    "GROUP BY prov",
    "ORDER BY total DESC",
    "LIMIT 8",
  ].join("\n");

  const aiObsSql = [
    "SELECT",
    "  coalesce(nullIf(toString(properties.$ai_provider), ''), 'unknown') AS prov,",
    "  coalesce(nullIf(toString(properties.$ai_model), ''), 'unknown') AS mdl,",
    "  count() AS cnt,",
    "  countIf(toString(properties.$ai_is_error) = 'true') AS errs,",
    "  round(avgOrNull(toFloat64OrNull(toString(properties.$ai_latency))), 2) AS avg_sec",
    "FROM events",
    `WHERE event = '$ai_generation' AND timestamp >= now() - ${intervalSql}`,
    "GROUP BY prov, mdl",
    "ORDER BY cnt DESC",
    "LIMIT 8",
  ].join("\n");

  const versionsSql = [
    "SELECT",
    "  coalesce(nullIf(toString(properties.app_version), ''), 'unknown') AS ver,",
    "  coalesce(nullIf(toString(properties.platform), ''), 'unknown') AS plat,",
    "  uniq(distinct_id) AS users,",
    "  count() AS opens",
    "FROM events",
    `WHERE event = 'app_opened' AND timestamp >= now() - ${intervalSql}`,
    "GROUP BY ver, plat",
    "ORDER BY users DESC, opens DESC",
    "LIMIT 10",
  ].join("\n");

  const topEventsSql = [
    "SELECT",
    "  event,",
    "  count() AS cnt,",
    "  uniq(distinct_id) AS users",
    "FROM events",
    `WHERE timestamp >= now() - ${intervalSql}`,
    "  AND event NOT IN ('$pageview', '$pageleave', '$autocapture', '$set', '$identify', '$web_vitals', '$feature_flag_called')",
    "GROUP BY event",
    "ORDER BY cnt DESC",
    "LIMIT 10",
  ].join("\n");

  const exceptionsSql = [
    "SELECT",
    "  timestamp,",
    "  distinct_id,",
    "  coalesce(nullIf(JSONExtractString(toString(properties.$exception_list), 1, 'value'), ''), nullIf(JSONExtractString(toString(properties.$exception_list), 1, 'type'), ''), nullIf(toString(properties.$exception_message), ''), nullIf(toString(properties.$exception_type), ''), 'Exception') AS msg,",
    "  nullIf(toString(properties.app_version), '') AS ver,",
    "  nullIf(toString(properties.platform), '') AS plat",
    "FROM events",
    `WHERE event = '$exception' AND timestamp >= now() - ${intervalSql}`,
    "ORDER BY timestamp DESC",
    "LIMIT 8",
  ].join("\n");

  const [sumRes, verRes, topRes, excRes, connRes, aiRes] = await Promise.all([
    runHogQLQuery(queryHost, projectId, personalApiKey, summarySql, fetchImpl),
    runHogQLQuery(queryHost, projectId, personalApiKey, versionsSql, fetchImpl),
    runHogQLQuery(
      queryHost,
      projectId,
      personalApiKey,
      topEventsSql,
      fetchImpl,
    ),
    runHogQLQuery(
      queryHost,
      projectId,
      personalApiKey,
      exceptionsSql,
      fetchImpl,
    ),
    runHogQLQuery(
      queryHost,
      projectId,
      personalApiKey,
      connectionTestsSql,
      fetchImpl,
    ),
    runHogQLQuery(queryHost, projectId, personalApiKey, aiObsSql, fetchImpl),
  ]);

  if (!sumRes.ok) {
    return {
      ...empty,
      configured: true,
      error: sumRes.error,
    };
  }

  const sRow = sumRes.results[0] ?? [];
  const num = (v: unknown) => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
  };

  const activeAppUsers = num(sRow[6]);

  return {
    configured: true,
    window,
    projectId,
    projectUrl,
    summary: {
      dau24h: num(sRow[0]),
      wau7d: num(sRow[1]),
      appOpens: num(sRow[2]),
      aiGenerations: num(sRow[3]),
      exceptions: num(sRow[4]),
      totalEvents: num(sRow[5]),
      activeAppUsers,
      usersWithLlmKey: num(sRow[7]),
      usersWithSttKey: num(sRow[8]),
    },
    funnel: {
      opened: activeAppUsers,
      keySaved: num(sRow[9]),
      connectionTested: num(sRow[10]),
      usedFeature: num(sRow[11]),
      completed: num(sRow[12]),
    },
    connectionTests: connRes.ok
      ? connRes.results.map((r) => ({
          provider: asNullableString(r[0]) ?? "unknown",
          total: num(r[1]),
          passed: num(r[2]),
          failed: num(r[3]),
          avgLatencyMs: num(r[4]),
        }))
      : [],
    aiObservability: aiRes.ok
      ? aiRes.results.map((r) => ({
          provider: asNullableString(r[0]) ?? "unknown",
          model: asNullableString(r[1]) ?? "unknown",
          count: num(r[2]),
          errors: num(r[3]),
          avgLatencySec: num(r[4]),
        }))
      : [],
    versions: verRes.ok
      ? verRes.results.map((r) => ({
          version: asNullableString(r[0]) ?? "unknown",
          platform: asNullableString(r[1]) ?? "unknown",
          users: num(r[2]),
          opens: num(r[3]),
        }))
      : [],
    topEvents: topRes.ok
      ? topRes.results.map((r) => ({
          event: asNullableString(r[0]) ?? "unknown",
          count: num(r[1]),
          users: num(r[2]),
        }))
      : [],
    recentExceptions: excRes.ok
      ? excRes.results.map((r) => ({
          timestamp: asNullableString(r[0]) ?? new Date().toISOString(),
          distinctId: asNullableString(r[1]) ?? "unknown",
          message: asNullableString(r[2]) ?? "Exception",
          version: asNullableString(r[3]),
          platform: asNullableString(r[4]),
        }))
      : [],
  };
}

export interface PostHogUserProfile {
  configured: boolean;
  personUrl: string | null;
  lastSeenAt: string | null;
  firstSeenAt: string | null;
  appVersion: string | null;
  platform: string | null;
  surface: string | null;
  os: string | null;
  osVersion: string | null;
  screenResolution: string | null;
  language: string | null;
  location: {
    city: string | null;
    region: string | null;
    country: string | null;
    countryCode: string | null;
    timezone: string | null;
  };
  hasLlmKey: boolean | null;
  hasSttKey: boolean | null;
  sttProvider: string | null;
  summary30d: {
    sessions: number;
    totalEvents: number;
    appOpens: number;
    aiGenerations: number;
    connectionTestsTotal: number;
    connectionTestsPassed: number;
    exceptions: number;
  };
  recentEvents: {
    timestamp: string;
    event: string;
    detail: string | null;
    version: string | null;
    platform: string | null;
  }[];
  error?: string;
}

/**
 * Query per-user PostHog profile details (last seen, app version/platform,
 * BYOK key readiness, 30d activity counts, and recent product timeline).
 */
export async function queryPostHogUserProfile(
  env: Env | undefined,
  userId: string,
  userEmail?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<PostHogUserProfile> {
  const { personalApiKey, projectId, queryHost } =
    resolvePostHogQueryConfig(env);
  const personUrl = projectId
    ? `${queryHost}/project/${projectId}/person/${encodeURIComponent(userId)}`
    : null;

  const empty: PostHogUserProfile = {
    configured: false,
    personUrl,
    lastSeenAt: null,
    firstSeenAt: null,
    appVersion: null,
    platform: null,
    surface: null,
    os: null,
    osVersion: null,
    screenResolution: null,
    language: null,
    location: {
      city: null,
      region: null,
      country: null,
      countryCode: null,
      timezone: null,
    },
    hasLlmKey: null,
    hasSttKey: null,
    sttProvider: null,
    summary30d: {
      sessions: 0,
      totalEvents: 0,
      appOpens: 0,
      aiGenerations: 0,
      connectionTestsTotal: 0,
      connectionTestsPassed: 0,
      exceptions: 0,
    },
    recentEvents: [],
  };

  if (!personalApiKey || !projectId) {
    return empty;
  }

  const safeUid = escapeHogQLString(userId);
  const identityPredicates = [
    `distinct_id = '${safeUid}'`,
    `toString(properties.user_id) = '${safeUid}'`,
  ];
  if (userEmail && userEmail.trim().length > 0) {
    const safeEmail = escapeHogQLString(userEmail.trim().toLowerCase());
    identityPredicates.push(`lower(toString(distinct_id)) = '${safeEmail}'`);
    identityPredicates.push(
      `lower(toString(properties.user_email)) = '${safeEmail}'`,
    );
  }
  const userWhere = `(${identityPredicates.join(" OR ")})`;

  const profileSql = [
    "SELECT",
    "  max(timestamp) AS last_seen,",
    "  min(timestamp) AS first_seen,",
    "  argMaxIf(nullIf(toString(properties.app_version), ''), timestamp, nullIf(toString(properties.app_version), '') IS NOT NULL) AS app_version,",
    "  argMaxIf(nullIf(toString(properties.platform), ''), timestamp, nullIf(toString(properties.platform), '') IS NOT NULL) AS platform,",
    "  argMaxIf(nullIf(toString(properties.surface), ''), timestamp, nullIf(toString(properties.surface), '') IS NOT NULL) AS surface,",
    "  argMaxIf(toString(properties.has_llm_key), timestamp, event = 'app_opened' AND properties.has_llm_key IS NOT NULL) AS has_llm_key,",
    "  argMaxIf(toString(properties.has_stt_key), timestamp, event = 'app_opened' AND properties.has_stt_key IS NOT NULL) AS has_stt_key,",
    "  argMaxIf(nullIf(toString(properties.stt_provider), ''), timestamp, event = 'app_opened' AND nullIf(toString(properties.stt_provider), '') IS NOT NULL) AS stt_provider,",
    "  countIf(timestamp >= now() - INTERVAL 30 DAY) AS events_30d,",
    "  countIf(event = 'app_opened' AND timestamp >= now() - INTERVAL 30 DAY) AS opens_30d,",
    "  countIf(event = '$ai_generation' AND timestamp >= now() - INTERVAL 30 DAY) AS ai_30d,",
    "  countIf(event = 'byok_connection_tested' AND timestamp >= now() - INTERVAL 30 DAY) AS conn_total_30d,",
    "  countIf(event = 'byok_connection_tested' AND toString(properties.ok) = 'true' AND timestamp >= now() - INTERVAL 30 DAY) AS conn_pass_30d,",
    "  countIf(event = '$exception' AND timestamp >= now() - INTERVAL 30 DAY) AS exc_30d,",
    "  uniqIf(nullIf(toString(properties.$session_id), ''), timestamp >= now() - INTERVAL 30 DAY) AS sessions_30d,",
    "  argMaxIf(nullIf(toString(properties.$os), ''), timestamp, nullIf(toString(properties.$os), '') IS NOT NULL) AS os,",
    "  argMaxIf(nullIf(toString(properties.$os_version), ''), timestamp, nullIf(toString(properties.$os_version), '') IS NOT NULL) AS os_ver,",
    "  argMaxIf(nullIf(toString(properties.$screen_width), ''), timestamp, nullIf(toString(properties.$screen_width), '') IS NOT NULL) AS scr_w,",
    "  argMaxIf(nullIf(toString(properties.$screen_height), ''), timestamp, nullIf(toString(properties.$screen_height), '') IS NOT NULL) AS scr_h,",
    "  argMaxIf(nullIf(toString(properties.$browser_language), ''), timestamp, nullIf(toString(properties.$browser_language), '') IS NOT NULL) AS lang,",
    "  argMaxIf(nullIf(toString(properties.$geoip_city_name), ''), timestamp, nullIf(toString(properties.$geoip_city_name), '') IS NOT NULL) AS city,",
    "  argMaxIf(nullIf(toString(properties.$geoip_subdivision_1_name), ''), timestamp, nullIf(toString(properties.$geoip_subdivision_1_name), '') IS NOT NULL) AS region,",
    "  argMaxIf(nullIf(toString(properties.$geoip_country_name), ''), timestamp, nullIf(toString(properties.$geoip_country_name), '') IS NOT NULL) AS country,",
    "  argMaxIf(nullIf(toString(properties.$geoip_country_code), ''), timestamp, nullIf(toString(properties.$geoip_country_code), '') IS NOT NULL) AS country_code,",
    "  argMaxIf(coalesce(nullIf(toString(properties.$geoip_time_zone), ''), nullIf(toString(properties.$timezone), '')), timestamp, coalesce(nullIf(toString(properties.$geoip_time_zone), ''), nullIf(toString(properties.$timezone), '')) IS NOT NULL) AS tz",
    "FROM events",
    `WHERE ${userWhere} AND timestamp >= now() - INTERVAL 90 DAY`,
  ].join("\n");

  const timelineSql = [
    "SELECT",
    "  timestamp,",
    "  event,",
    "  coalesce(",
    "    nullIf(JSONExtractString(toString(properties.$exception_list), 1, 'value'), ''),",
    "    nullIf(toString(properties.$ai_model), ''),",
    "    nullIf(toString(properties.model), ''),",
    "    nullIf(toString(properties.provider), ''),",
    "    nullIf(toString(properties.event_type), ''),",
    "    nullIf(toString(properties.mode), ''),",
    "    ''",
    "  ) AS detail,",
    "  nullIf(toString(properties.app_version), '') AS ver,",
    "  nullIf(toString(properties.platform), '') AS plat,",
    "  toString(properties.ok) AS ok_flag",
    "FROM events",
    `WHERE ${userWhere} AND timestamp >= now() - INTERVAL 30 DAY`,
    "  AND event NOT IN ('$pageview', '$pageleave', '$autocapture', '$set', '$identify', '$web_vitals', '$feature_flag_called')",
    "ORDER BY timestamp DESC",
    "LIMIT 15",
  ].join("\n");

  const [profRes, timeRes] = await Promise.all([
    runHogQLQuery(
      queryHost,
      projectId,
      personalApiKey,
      profileSql,
      fetchImpl,
      "blocking",
    ),
    runHogQLQuery(
      queryHost,
      projectId,
      personalApiKey,
      timelineSql,
      fetchImpl,
      "blocking",
    ),
  ]);

  if (!profRes.ok) {
    return {
      ...empty,
      configured: true,
      error: profRes.error,
    };
  }

  const row = profRes.results[0] ?? [];
  const num = (v: unknown) => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
  };
  const parseTriBool = (v: unknown): boolean | null => {
    const s = asNullableString(v);
    if (s === "true" || s === "1") return true;
    if (s === "false" || s === "0") return false;
    return null;
  };

  const totalEvents30d = num(row[8]);
  // ClickHouse max(timestamp) on 0 matching rows can return epoch 1970-01-01; guard it.
  const rawLastSeen = asNullableString(row[0]);
  const rawFirstSeen = asNullableString(row[1]);
  const validTs = (ts: string | null) =>
    ts && !ts.startsWith("1970-01-01") ? ts : null;

  const scrW = asNullableString(row[17]);
  const scrH = asNullableString(row[18]);

  return {
    configured: true,
    personUrl,
    lastSeenAt: validTs(rawLastSeen),
    firstSeenAt: validTs(rawFirstSeen),
    appVersion: asNullableString(row[2]),
    platform: asNullableString(row[3]),
    surface: asNullableString(row[4]),
    os: asNullableString(row[15]),
    osVersion: asNullableString(row[16]),
    screenResolution: scrW && scrH ? `${scrW}×${scrH}` : null,
    language: asNullableString(row[19]),
    location: {
      city: asNullableString(row[20]),
      region: asNullableString(row[21]),
      country: asNullableString(row[22]),
      countryCode: asNullableString(row[23]),
      timezone: asNullableString(row[24]),
    },
    hasLlmKey: parseTriBool(row[5]),
    hasSttKey: parseTriBool(row[6]),
    sttProvider: asNullableString(row[7]),
    summary30d: {
      sessions: num(row[14]),
      totalEvents: totalEvents30d,
      appOpens: num(row[9]),
      aiGenerations: num(row[10]),
      connectionTestsTotal: num(row[11]),
      connectionTestsPassed: num(row[12]),
      exceptions: num(row[13]),
    },
    recentEvents: timeRes.ok
      ? timeRes.results.map((r) => {
          const evName = asNullableString(r[1]) ?? "event";
          const baseDetail = asNullableString(r[2]);
          const okFlag = asNullableString(r[5]);
          const detail =
            evName === "byok_connection_tested" &&
            (okFlag === "true" || okFlag === "false")
              ? `${baseDetail ? `${baseDetail} · ` : ""}${okFlag === "true" ? "passed" : "failed"}`
              : baseDetail;
          return {
            timestamp: asNullableString(r[0]) ?? new Date().toISOString(),
            event: evName,
            detail,
            version: asNullableString(r[3]),
            platform: asNullableString(r[4]),
          };
        })
      : [],
  };
}
