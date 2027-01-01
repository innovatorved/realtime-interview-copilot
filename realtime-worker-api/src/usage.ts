/**
 * Usage tracking helper.
 *
 * Records one row per tracked user action into `usage_event`. Designed to be
 * cheap to call from request handlers:
 *   - All writes go through ctx.waitUntil so they never block the response.
 *   - Failures are logged but swallowed (we must never break a request
 *     because an analytics insert failed).
 *   - No prompt bodies are persisted — only approximate char counts — so the
 *     table stays small and privacy-preserving.
 *
 * Usage example:
 *
 *   recordUsage(env, ctx, request, userCtx, "completion", {
 *     flag: "copilot", model: "gemini-3.8-flash",
 *     promptChars: prompt.length, responseChars: outBytes, status: "ok",
 *   });
 */

import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { getDb } from "./db";
import type * as schemaTypes from "./db/schema";
import { usageEvent, usageEventRollup, user as userTable } from "./db/schema";
import type { Env } from "./env";
import { getClientIpFromHeaders } from "./lib/ip";

export interface TrackedUser {
  id: string;
  email?: string | null;
}

export interface UsageEventExtra {
  flag?: string | null;
  model?: string | null;
  promptChars?: number;
  responseChars?: number;
  durationMsOverride?: number;
  status?: "ok" | "error" | "rate_limited";
  errorCode?: string | null;
  metadata?: Record<string, unknown>;
}

type MinimalEnv = Pick<Env, "DB">;

function uaOf(request: Request): string | null {
  const ua = request.headers.get("user-agent");
  if (!ua) return null;
  return ua.slice(0, 500);
}

const HOUR_MS = 3_600_000;

export function toHourBucketStart(date: Date): Date {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}

function extractMetadataString(
  meta: Record<string, unknown> | undefined,
  key: string,
): string {
  const value = meta?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function extractMetadataAudioSeconds(
  meta: Record<string, unknown> | undefined,
): number {
  const value = meta?.audioSeconds;
  if (typeof value === "number") return clampInt(value);
  if (typeof value === "string" && value.trim().length > 0) {
    return clampInt(Number(value));
  }
  return 0;
}

/**
 * Record a single completed usage event in `usage_event` and update its hourly
 * aggregate in `usage_event_rollup` atomically via `db.batch` inside
 * `ctx.waitUntil`. Failures are logged but swallowed so analytics never break
 * a user request.
 */
export function recordUsage(
  env: MinimalEnv,
  ctx: ExecutionContext,
  request: Request,
  user: TrackedUser | null,
  action: string,
  extra: UsageEventExtra = {},
): void {
  const ipAddress = getClientIpFromHeaders(request.headers);
  const userAgent = uaOf(request);
  const meta = extra.metadata;
  const hasMeta = Boolean(meta && Object.keys(meta).length > 0);
  const durationMs =
    extra.durationMsOverride !== undefined
      ? clampInt(extra.durationMsOverride)
      : 0;
  const promptChars = clampInt(extra.promptChars ?? 0);
  const responseChars = clampInt(extra.responseChars ?? 0);
  const status = extra.status ?? "ok";
  const isError = status !== "ok" ? 1 : 0;
  const modelKey = extra.model ?? "";
  const providerKey = extractMetadataString(meta, "provider");
  const hostKey = extractMetadataString(meta, "host").toLowerCase();
  const audioSeconds = extractMetadataAudioSeconds(meta);

  ctx.waitUntil(
    (async () => {
      try {
        const db = getDb(env as Env);
        const now = new Date();
        const bucketStart = toHourBucketStart(now);
        await db.batch([
          db.insert(usageEvent).values({
            id: crypto.randomUUID(),
            userId: user?.id ?? null,
            userEmail: user?.email ?? null,
            action,
            flag: extra.flag ?? null,
            model: extra.model ?? null,
            promptChars,
            responseChars,
            durationMs,
            status,
            errorCode: extra.errorCode ?? null,
            ipAddress,
            userAgent,
            metadata: hasMeta ? JSON.stringify(meta) : null,
            createdAt: now,
          }),
          db
            .insert(usageEventRollup)
            .values({
              bucketStart,
              action,
              model: modelKey,
              provider: providerKey,
              host: hostKey,
              events: 1,
              errors: isError,
              promptChars,
              responseChars,
              durationMs,
              audioSeconds,
            })
            .onConflictDoUpdate({
              target: [
                usageEventRollup.bucketStart,
                usageEventRollup.action,
                usageEventRollup.model,
                usageEventRollup.provider,
                usageEventRollup.host,
              ],
              set: {
                events: sql`${usageEventRollup.events} + 1`,
                errors: sql`${usageEventRollup.errors} + ${isError}`,
                promptChars: sql`${usageEventRollup.promptChars} + ${promptChars}`,
                responseChars: sql`${usageEventRollup.responseChars} + ${responseChars}`,
                durationMs: sql`${usageEventRollup.durationMs} + ${durationMs}`,
                audioSeconds: sql`${usageEventRollup.audioSeconds} + ${audioSeconds}`,
              },
            }),
        ]);
      } catch (e) {
        // Never let analytics failures affect the request. Log only.
        console.warn("[usage] insert failed:", e);
      }
    })(),
  );
}

function clampInt(n: number): number {
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), 2_000_000_000);
}

// Query helpers used by both user-facing and admin endpoints.

type Db = DrizzleD1Database<typeof schemaTypes>;

type PerActionRow = {
  action: string;
  events: number;
  promptChars: number;
  responseChars: number;
  durationMs: number;
  errors: number;
};

function sumPerAction(perAction: readonly PerActionRow[]) {
  return perAction.reduce(
    (acc, row) => ({
      events: acc.events + Number(row.events ?? 0),
      promptChars: acc.promptChars + Number(row.promptChars ?? 0),
      responseChars: acc.responseChars + Number(row.responseChars ?? 0),
      durationMs: acc.durationMs + Number(row.durationMs ?? 0),
      errors: acc.errors + Number(row.errors ?? 0),
    }),
    { events: 0, promptChars: 0, responseChars: 0, durationMs: 0, errors: 0 },
  );
}

const usageAggregateColumns = {
  events: count(),
  promptChars: sql<number>`COALESCE(SUM(${usageEvent.promptChars}), 0)`,
  responseChars: sql<number>`COALESCE(SUM(${usageEvent.responseChars}), 0)`,
  durationMs: sql<number>`COALESCE(SUM(${usageEvent.durationMs}), 0)`,
  errors: sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.status} != 'ok' THEN 1 ELSE 0 END), 0)`,
};

function queryPerActionUsage(db: Db, where: SQL | undefined) {
  return db
    .select({
      action: usageEvent.action,
      ...usageAggregateColumns,
    })
    .from(usageEvent)
    .where(where)
    .groupBy(usageEvent.action);
}

export interface UserUsagePerModelRow {
  model: string;
  action: string;
  provider: string;
  host: string | null;
  events: number;
  promptChars: number;
  responseChars: number;
  audioSeconds: number;
  errors: number;
}

export interface UserUsageProviderSplit {
  llm: { openai: number; openaiCompatible: number };
  stt: { openai: number; deepgram: number };
}

const BYOK_USAGE_ACTIONS = [
  "completion",
  "stt_session",
  "ask_mic",
  "deepgram_key",
] as const;

/**
 * Aggregate counts + totals for a single user over a window. Returns overall
 * totals (including audioSeconds), per-action breakdown, LLM/STT provider
 * splits, and per-model breakdown.
 */
export async function getUserUsageSummary(db: Db, userId: string, since: Date) {
  const userWhere = and(
    eq(usageEvent.userId, userId),
    gte(usageEvent.createdAt, since),
  );

  const providerExpr = sql<
    string | null
  >`CASE WHEN json_valid(${usageEvent.metadata}) THEN json_extract(${usageEvent.metadata}, '$.provider') ELSE NULL END`;
  const hostExpr = sql<
    string | null
  >`CASE WHEN json_valid(${usageEvent.metadata}) THEN json_extract(${usageEvent.metadata}, '$.host') ELSE NULL END`;
  const audioExpr = sql<number>`CASE WHEN json_valid(${usageEvent.metadata}) AND CAST(COALESCE(json_extract(${usageEvent.metadata}, '$.audioSeconds'), 0) AS INTEGER) > 0 THEN CAST(json_extract(${usageEvent.metadata}, '$.audioSeconds') AS INTEGER) ELSE 0 END`;

  const [perAction, groupedRows] = await Promise.all([
    queryPerActionUsage(db, userWhere),
    db
      .select({
        action: usageEvent.action,
        model: usageEvent.model,
        provider: providerExpr.as("meta_provider"),
        host: hostExpr.as("meta_host"),
        events: count(),
        promptChars:
          sql<number>`COALESCE(SUM(${usageEvent.promptChars}), 0)`.as(
            "sum_prompt_chars",
          ),
        responseChars:
          sql<number>`COALESCE(SUM(${usageEvent.responseChars}), 0)`.as(
            "sum_response_chars",
          ),
        audioSeconds:
          sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.action} IN ('stt_session', 'ask_mic', 'deepgram_key') THEN ${audioExpr} ELSE 0 END), 0)`.as(
            "sum_audio_seconds",
          ),
        errors:
          sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.status} != 'ok' THEN 1 ELSE 0 END), 0)`.as(
            "sum_errors",
          ),
      })
      .from(usageEvent)
      .where(
        and(userWhere, inArray(usageEvent.action, [...BYOK_USAGE_ACTIONS])),
      )
      .groupBy(usageEvent.action, usageEvent.model, providerExpr, hostExpr)
      .orderBy(desc(count()))
      .limit(200),
  ]);

  const providerSplit: UserUsageProviderSplit = {
    llm: { openai: 0, openaiCompatible: 0 },
    stt: { openai: 0, deepgram: 0 },
  };

  let completions = 0;
  let sttSessions = 0;
  let audioSeconds = 0;
  const perModelMap = new Map<string, UserUsagePerModelRow>();

  for (const row of groupedRows) {
    const events = Number(row.events ?? 0);
    const promptChars = Number(row.promptChars ?? 0);
    const responseChars = Number(row.responseChars ?? 0);
    const rowAudioSeconds = Number(row.audioSeconds ?? 0);
    const errors = Number(row.errors ?? 0);
    const normalizedHost =
      typeof row.host === "string" && row.host.trim().length > 0
        ? row.host.trim().toLowerCase()
        : null;

    audioSeconds += rowAudioSeconds;

    let resolvedProvider: string;
    if (row.action === "completion") {
      completions += events;
      const llmProvider = inferLlmProvider(
        row.model,
        row.provider,
        normalizedHost,
      );
      providerSplit.llm[llmProvider] += events;
      resolvedProvider =
        row.provider === "openai" || row.provider === "openai_compatible"
          ? row.provider
          : llmProvider === "openai"
            ? "openai"
            : "openai_compatible";
    } else {
      sttSessions += events;
      const sttProvider = inferSttProvider(
        row.action,
        row.model,
        row.provider,
        normalizedHost,
      );
      if (sttProvider === "openai") providerSplit.stt.openai += events;
      else if (sttProvider === "deepgram") providerSplit.stt.deepgram += events;
      resolvedProvider =
        row.provider === "deepgram" ||
        row.provider === "openai" ||
        row.provider === "openai_compatible"
          ? row.provider
          : (sttProvider ?? "unknown");
    }

    const modelName = typeof row.model === "string" ? row.model.trim() : "";
    if (modelName.length > 0) {
      const key = `${row.action}\0${resolvedProvider}\0${normalizedHost ?? ""}\0${modelName}`;
      const existing = perModelMap.get(key);
      if (existing) {
        existing.events += events;
        existing.promptChars += promptChars;
        existing.responseChars += responseChars;
        existing.audioSeconds += rowAudioSeconds;
        existing.errors += errors;
      } else {
        perModelMap.set(key, {
          model: modelName,
          action: row.action,
          provider: resolvedProvider,
          host: normalizedHost,
          events,
          promptChars,
          responseChars,
          audioSeconds: rowAudioSeconds,
          errors,
        });
      }
    }
  }

  const perModel = Array.from(perModelMap.values())
    .sort((a, b) => b.events - a.events || b.audioSeconds - a.audioSeconds)
    .slice(0, 50);

  return {
    totals: {
      ...sumPerAction(perAction),
      completions,
      sttSessions,
      audioSeconds,
    },
    perAction,
    providerSplit,
    perModel,
  };
}

/**
 * Per-user leaderboard for admin: top N users by event count in window.
 * Joins `user` for email/name display. `userId` is nullable on usage_event
 * (anonymous actions) — we exclude those here.
 */
export async function getTopUsersByUsage(
  db: Db,
  since: Date,
  limit: number,
  offset = 0,
) {
  return await db
    .select({
      userId: usageEvent.userId,
      userEmail: userTable.email,
      userName: userTable.name,
      ...usageAggregateColumns,
      lastSeen: sql<number>`MAX(${usageEvent.createdAt})`,
    })
    .from(usageEvent)
    .leftJoin(userTable, eq(userTable.id, usageEvent.userId))
    .where(
      and(
        gte(usageEvent.createdAt, since),
        sql`${usageEvent.userId} IS NOT NULL`,
      ),
    )
    .groupBy(usageEvent.userId)
    .orderBy(desc(count()))
    .limit(limit)
    .offset(offset);
}

/** System-wide totals and per-action split across all users. */
export async function getSystemUsageSummary(db: Db, since: Date) {
  const sinceBucket = toHourBucketStart(since);
  const [[userRow], perAction] = await Promise.all([
    db
      .select({
        uniqueUsers: sql<number>`COUNT(DISTINCT ${usageEvent.userId})`.as(
          "uniqueUsers",
        ),
      })
      .from(usageEvent)
      .where(gte(usageEvent.createdAt, since)),
    db
      .select({
        action: usageEventRollup.action,
        events: sql<number>`COALESCE(SUM(${usageEventRollup.events}), 0)`.as(
          "events",
        ),
        promptChars:
          sql<number>`COALESCE(SUM(${usageEventRollup.promptChars}), 0)`.as(
            "promptChars",
          ),
        responseChars:
          sql<number>`COALESCE(SUM(${usageEventRollup.responseChars}), 0)`.as(
            "responseChars",
          ),
        durationMs:
          sql<number>`COALESCE(SUM(${usageEventRollup.durationMs}), 0)`.as(
            "durationMs",
          ),
        errors: sql<number>`COALESCE(SUM(${usageEventRollup.errors}), 0)`.as(
          "errors",
        ),
      })
      .from(usageEventRollup)
      .where(gte(usageEventRollup.bucketStart, sinceBucket))
      .groupBy(usageEventRollup.action),
  ]);

  return {
    totals: {
      ...sumPerAction(perAction),
      uniqueUsers: Number(userRow?.uniqueUsers ?? 0),
    },
    perAction,
  };
}

/**
 * Bucketed timeseries of event counts for the given window.
 * `bucketSeconds` is the bucket width; returned rows are sparse (no
 * zero-filling — the caller densifies if needed).
 * System-wide queries read from `usage_event_rollup`; per-user queries read
 * from `usage_event` directly via `usage_event_user_created_idx`.
 */
export async function getUsageTimeseries(
  d1: D1Database,
  since: Date,
  bucketSeconds: number,
  userId?: string | null,
) {
  const startEpoch = Math.floor(since.getTime() / 1000);
  if (!userId) {
    const sinceBucketEpoch = Math.floor(startEpoch / 3600) * 3600;
    const stmt = d1.prepare(
      `SELECT MAX(0, (bucketStart - ?1) / ?2) AS bucket,
              COALESCE(SUM(events), 0) AS events,
              COALESCE(SUM(promptChars), 0) AS promptChars,
              COALESCE(SUM(responseChars), 0) AS responseChars,
              COALESCE(SUM(durationMs), 0) AS durationMs,
              COALESCE(SUM(errors), 0) AS errors
       FROM usage_event_rollup
       WHERE bucketStart >= ?3
       GROUP BY bucket
       ORDER BY bucket`,
    );
    const { results } = await stmt
      .bind(startEpoch, bucketSeconds, sinceBucketEpoch)
      .all<{
        bucket: number;
        events: number;
        promptChars: number;
        responseChars: number;
        durationMs: number;
        errors: number;
      }>();
    return results;
  }

  const stmt = d1.prepare(
    `SELECT ((createdAt - ?1) / ?2) AS bucket, COUNT(*) AS events,
            COALESCE(SUM(CASE WHEN action = 'completion' THEN 1 ELSE 0 END), 0) AS completions,
            COALESCE(SUM(promptChars), 0) AS promptChars,
            COALESCE(SUM(responseChars), 0) AS responseChars,
            COALESCE(SUM(durationMs), 0) AS durationMs,
            COALESCE(SUM(CASE WHEN action IN ('stt_session', 'ask_mic', 'deepgram_key') AND json_valid(metadata) AND CAST(COALESCE(json_extract(metadata, '$.audioSeconds'), 0) AS INTEGER) > 0 THEN CAST(json_extract(metadata, '$.audioSeconds') AS INTEGER) ELSE 0 END), 0) AS audioSeconds,
            COALESCE(SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END), 0) AS errors
     FROM usage_event
     WHERE createdAt >= ?3 AND userId = ?4
     GROUP BY bucket
     ORDER BY bucket`,
  );
  const { results } = await stmt
    .bind(startEpoch, bucketSeconds, startEpoch, userId)
    .all<{
      bucket: number;
      events: number;
      completions: number;
      promptChars: number;
      responseChars: number;
      durationMs: number;
      audioSeconds: number;
      errors: number;
    }>();
  return results;
}

/**
 * Per-(action, model) usage breakdown ordered by event count descending.
 * System-wide queries read from `usage_event_rollup`; per-user queries read
 * from `usage_event` directly via `usage_event_user_created_idx`.
 */
export async function getUsagePerModel(
  db: Db,
  since: Date,
  userId?: string | null,
  limit = 25,
): Promise<
  Array<{
    action: string;
    model: string | null;
    events: number;
    errors: number;
  }>
> {
  if (!userId) {
    const sinceBucket = toHourBucketStart(since);
    const totalEventsExpr =
      sql<number>`COALESCE(SUM(${usageEventRollup.events}), 0)`.as("events");
    const rows = await db
      .select({
        action: usageEventRollup.action,
        model: usageEventRollup.model,
        events: totalEventsExpr,
        errors: sql<number>`COALESCE(SUM(${usageEventRollup.errors}), 0)`.as(
          "errors",
        ),
      })
      .from(usageEventRollup)
      .where(
        and(
          gte(usageEventRollup.bucketStart, sinceBucket),
          ne(usageEventRollup.model, ""),
        ),
      )
      .groupBy(usageEventRollup.action, usageEventRollup.model)
      .orderBy(desc(sql`SUM(${usageEventRollup.events})`))
      .limit(limit);

    return rows.map((r) => ({
      action: r.action,
      model: r.model || null,
      events: Number(r.events ?? 0),
      errors: Number(r.errors ?? 0),
    }));
  }

  const rows = await db
    .select({
      action: usageEvent.action,
      model: usageEvent.model,
      events: count(),
      errors:
        sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.status} != 'ok' THEN 1 ELSE 0 END), 0)`.as(
          "errors",
        ),
    })
    .from(usageEvent)
    .where(
      and(
        eq(usageEvent.userId, userId),
        gte(usageEvent.createdAt, since),
        isNotNull(usageEvent.model),
        ne(usageEvent.model, ""),
      ),
    )
    .groupBy(usageEvent.action, usageEvent.model)
    .orderBy(desc(count()))
    .limit(limit);

  return rows.map((r) => ({
    action: r.action,
    model: r.model ?? null,
    events: Number(r.events ?? 0),
    errors: Number(r.errors ?? 0),
  }));
}

function inferLlmProvider(
  model: string | null,
  provider: string | null,
  host: string | null,
): "openai" | "openaiCompatible" {
  if (provider === "openai") return "openai";
  if (provider === "openai_compatible") return "openaiCompatible";
  if (typeof host === "string") {
    const h = host.trim().toLowerCase();
    if (h === "api.openai.com") return "openai";
    if (h.length > 0) return "openaiCompatible";
  }
  if (model) {
    const m = model.toLowerCase();
    if (m.startsWith("gpt-") || /^o[134](-|$)/.test(m)) return "openai";
  }
  return "openaiCompatible";
}

function inferSttProvider(
  action: string,
  model: string | null,
  provider: string | null,
  host: string | null,
): "openai" | "deepgram" | null {
  if (provider === "openai" || provider === "openai_compatible") {
    return "openai";
  }
  if (provider === "deepgram") {
    return "deepgram";
  }
  if (typeof host === "string") {
    const h = host.toLowerCase();
    if (h.includes("deepgram")) return "deepgram";
    if (h.includes("openai")) return "openai";
  }
  if (action === "deepgram_key") return "deepgram";
  if (model) {
    const m = model.toLowerCase();
    if (m.includes("nova") || m.includes("deepgram") || m.includes("flux")) {
      return "deepgram";
    }
    if (m.startsWith("gpt-") || m.includes("whisper") || m.includes("openai")) {
      return "openai";
    }
  }
  return null;
}

export interface ByokUsage30d {
  completions30d: number;
  sttSessions30d: number;
  audioSeconds30d: number;
  errorEvents30d: number;
  llmSplit: { openai: number; openaiCompatible: number };
  sttSplit: { openai: number; deepgram: number };
  topModels: Array<{ model: string; action: string; events: number }>;
  topHosts: Array<{ host: string; events: number }>;
}

/**
 * 30-day BYOK telemetry summary (completions, STT sessions, audio seconds,
 * error count, LLM/STT provider splits, top models, and top hosts) for the
 * admin control plane. Reads pre-aggregated hourly rows from
 * `usage_event_rollup` so D1 reads scale with time buckets rather than raw
 * event count.
 */
export async function getByokUsage30d(
  db: Db,
  since: Date,
): Promise<ByokUsage30d> {
  const sinceBucket = toHourBucketStart(since);

  const [groupedRows, [totalsRow], modelRows] = await Promise.all([
    db
      .select({
        action: usageEventRollup.action,
        model: usageEventRollup.model,
        provider: usageEventRollup.provider,
        host: usageEventRollup.host,
        events: sql<number>`COALESCE(SUM(${usageEventRollup.events}), 0)`.as(
          "events",
        ),
      })
      .from(usageEventRollup)
      .where(
        and(
          gte(usageEventRollup.bucketStart, sinceBucket),
          inArray(usageEventRollup.action, [
            "completion",
            "stt_session",
            "ask_mic",
            "deepgram_key",
          ]),
        ),
      )
      .groupBy(
        usageEventRollup.action,
        usageEventRollup.model,
        usageEventRollup.provider,
        usageEventRollup.host,
      )
      .orderBy(desc(sql`SUM(${usageEventRollup.events})`))
      .limit(500),
    db
      .select({
        completions30d:
          sql<number>`COALESCE(SUM(CASE WHEN ${usageEventRollup.action} = 'completion' THEN ${usageEventRollup.events} ELSE 0 END), 0)`.as(
            "completions30d",
          ),
        sttSessions30d:
          sql<number>`COALESCE(SUM(CASE WHEN ${usageEventRollup.action} IN ('stt_session', 'ask_mic', 'deepgram_key') THEN ${usageEventRollup.events} ELSE 0 END), 0)`.as(
            "sttSessions30d",
          ),
        audioSeconds30d:
          sql<number>`COALESCE(SUM(CASE WHEN ${usageEventRollup.action} IN ('stt_session', 'ask_mic', 'deepgram_key') THEN ${usageEventRollup.audioSeconds} ELSE 0 END), 0)`.as(
            "audioSeconds30d",
          ),
        errorEvents30d:
          sql<number>`COALESCE(SUM(${usageEventRollup.errors}), 0)`.as(
            "errorEvents30d",
          ),
      })
      .from(usageEventRollup)
      .where(gte(usageEventRollup.bucketStart, sinceBucket)),
    db
      .select({
        model: usageEventRollup.model,
        action: usageEventRollup.action,
        events: sql<number>`COALESCE(SUM(${usageEventRollup.events}), 0)`.as(
          "events",
        ),
      })
      .from(usageEventRollup)
      .where(
        and(
          gte(usageEventRollup.bucketStart, sinceBucket),
          ne(usageEventRollup.model, ""),
        ),
      )
      .groupBy(usageEventRollup.model, usageEventRollup.action)
      .orderBy(desc(sql`SUM(${usageEventRollup.events})`))
      .limit(15),
  ]);

  const llmSplit = { openai: 0, openaiCompatible: 0 };
  const sttSplit = { openai: 0, deepgram: 0 };
  const hostCounts = new Map<string, number>();

  for (const row of groupedRows) {
    const events = Number(row.events ?? 0);
    if (typeof row.host === "string") {
      const host = row.host.trim().toLowerCase();
      if (host.length > 0) {
        hostCounts.set(host, (hostCounts.get(host) ?? 0) + events);
      }
    }

    if (row.action === "completion") {
      const llmProvider = inferLlmProvider(row.model, row.provider, row.host);
      llmSplit[llmProvider] += events;
    } else {
      const sttProvider = inferSttProvider(
        row.action,
        row.model,
        row.provider,
        row.host,
      );
      if (sttProvider === "openai") sttSplit.openai += events;
      else if (sttProvider === "deepgram") sttSplit.deepgram += events;
    }
  }

  const topModels = modelRows
    .filter(
      (r): r is { model: string; action: string; events: number } =>
        typeof r.model === "string" && r.model.length > 0,
    )
    .map((r) => ({
      model: r.model,
      action: r.action,
      events: Number(r.events ?? 0),
    }));

  const topHosts = Array.from(hostCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([host, events]) => ({ host, events }));

  return {
    completions30d: Number(totalsRow?.completions30d ?? 0),
    sttSessions30d: Number(totalsRow?.sttSessions30d ?? 0),
    audioSeconds30d: Number(totalsRow?.audioSeconds30d ?? 0),
    errorEvents30d: Number(totalsRow?.errorEvents30d ?? 0),
    llmSplit,
    sttSplit,
    topModels,
    topHosts,
  };
}
