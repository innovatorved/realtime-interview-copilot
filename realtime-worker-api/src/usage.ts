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
 *   const tracker = startUsage(env, ctx, request, userCtx, "completion", {
 *     flag: "copilot", model: "gemini-2.5-flash",
 *     promptChars: prompt.length,
 *   });
 *   // ... later ...
 *   tracker.finish({ responseChars: outBytes, status: "ok" });
 */

import type { DrizzleD1Database } from "drizzle-orm/d1";
import { and, count, desc, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { getDb } from "./db";
import { usageEvent, user as userTable } from "./db/schema";
import type * as schemaTypes from "./db/schema";
import { getClientIpFromHeaders } from "./lib/ip";

export interface TrackedUser {
  id: string;
  email?: string | null;
}

export interface StartUsageInit {
  flag?: string | null;
  model?: string | null;
  promptChars?: number;
  durationMsOverride?: number;
  metadata?: Record<string, unknown>;
}

export interface FinishUsageInit {
  status?: "ok" | "error" | "rate_limited";
  errorCode?: string | null;
  responseChars?: number;
  model?: string | null;
  durationMsOverride?: number;
  metadataPatch?: Record<string, unknown>;
}

interface UsageTracker {
  finish(init?: FinishUsageInit): void;
}

type MinimalEnv = { DB: D1Database };

function uaOf(request: Request): string | null {
  const ua = request.headers.get("user-agent");
  if (!ua) return null;
  return ua.slice(0, 500);
}

/**
 * Start a usage measurement. Returns an object with `.finish()` the caller
 * invokes once the response is ready. Safe to ignore the return value (drop
 * it on the floor) — the DB write still fires, but duration/status will be
 * "ok"/0 by default.
 */
function startUsage(
  env: MinimalEnv,
  ctx: ExecutionContext,
  request: Request,
  user: TrackedUser | null,
  action: string,
  init: StartUsageInit = {},
): UsageTracker {
  const startedAt = Date.now();
  let finished = false;

  const baseMeta: Record<string, unknown> = { ...(init.metadata ?? {}) };

  const doWrite = async (final: FinishUsageInit) => {
    try {
      const now = new Date();
      const rawDuration = final.durationMsOverride ?? init.durationMsOverride;
      const durationMs =
        rawDuration !== undefined
          ? clampInt(rawDuration)
          : Math.max(0, Date.now() - startedAt);
      const mergedMeta = { ...baseMeta, ...(final.metadataPatch ?? {}) };
      const hasMeta = Object.keys(mergedMeta).length > 0;

      await getDb(env as unknown as Parameters<typeof getDb>[0]).insert(usageEvent).values({
        id: crypto.randomUUID(),
        userId: user?.id ?? null,
        userEmail: user?.email ?? null,
        action,
        flag: init.flag ?? null,
        model: final.model ?? init.model ?? null,
        promptChars: clampInt(init.promptChars ?? 0),
        responseChars: clampInt(final.responseChars ?? 0),
        durationMs,
        status: final.status ?? "ok",
        errorCode: final.errorCode ?? null,
        ipAddress: getClientIpFromHeaders(request.headers),
        userAgent: uaOf(request),
        metadata: hasMeta ? JSON.stringify(mergedMeta) : null,
        createdAt: now,
      });
    } catch (e) {
      // Never let analytics failures affect the request. Log only.
      console.warn("[usage] insert failed:", e);
    }
  };

  return {
    finish(final: FinishUsageInit = {}) {
      if (finished) return;
      finished = true;
      ctx.waitUntil(doWrite(final));
    },
  };
}

/**
 * Convenience wrapper to record a single, already-completed event (no
 * duration tracking). Useful for fire-and-forget endpoints like note delete.
 */
export function recordUsage(
  env: MinimalEnv,
  ctx: ExecutionContext,
  request: Request,
  user: TrackedUser | null,
  action: string,
  extra: FinishUsageInit & StartUsageInit = {},
): void {
  const t = startUsage(env, ctx, request, user, action, {
    flag: extra.flag,
    model: extra.model,
    promptChars: extra.promptChars,
    durationMsOverride: extra.durationMsOverride,
    metadata: extra.metadata,
  });
  t.finish({
    status: extra.status,
    errorCode: extra.errorCode,
    responseChars: extra.responseChars,
    model: extra.model,
    durationMsOverride: extra.durationMsOverride,
    metadataPatch: extra.metadataPatch,
  });
}

function clampInt(n: number): number {
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), 2_000_000_000);
}

// Query helpers used by both user-facing and admin endpoints.

type Db = DrizzleD1Database<typeof schemaTypes>;

/**
 * Aggregate counts + totals for a single user over a window. Returns overall
 * totals plus a per-action breakdown.
 */
export async function getUserUsageSummary(db: Db, userId: string, since: Date) {
  const perAction = await db
    .select({
      action: usageEvent.action,
      events: count(),
      promptChars: sql<number>`COALESCE(SUM(${usageEvent.promptChars}), 0)`,
      responseChars: sql<number>`COALESCE(SUM(${usageEvent.responseChars}), 0)`,
      durationMs: sql<number>`COALESCE(SUM(${usageEvent.durationMs}), 0)`,
      errors: sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.status} != 'ok' THEN 1 ELSE 0 END), 0)`,
    })
    .from(usageEvent)
    .where(and(eq(usageEvent.userId, userId), gte(usageEvent.createdAt, since)))
    .groupBy(usageEvent.action);

  const totals = perAction.reduce(
    (acc, row) => ({
      events: acc.events + Number(row.events ?? 0),
      promptChars: acc.promptChars + Number(row.promptChars ?? 0),
      responseChars: acc.responseChars + Number(row.responseChars ?? 0),
      durationMs: acc.durationMs + Number(row.durationMs ?? 0),
      errors: acc.errors + Number(row.errors ?? 0),
    }),
    { events: 0, promptChars: 0, responseChars: 0, durationMs: 0, errors: 0 },
  );

  return {
    totals,
    perAction,
  };
}

/**
 * Per-user leaderboard for admin: top N users by event count in window.
 * Joins `user` for email/name display. `userId` is nullable on usage_event
 * (anonymous actions) — we exclude those here.
 */
export async function getTopUsersByUsage(db: Db, since: Date, limit: number, offset = 0) {
  return await db
    .select({
      userId: usageEvent.userId,
      userEmail: userTable.email,
      userName: userTable.name,
      events: count(),
      promptChars: sql<number>`COALESCE(SUM(${usageEvent.promptChars}), 0)`,
      responseChars: sql<number>`COALESCE(SUM(${usageEvent.responseChars}), 0)`,
      durationMs: sql<number>`COALESCE(SUM(${usageEvent.durationMs}), 0)`,
      errors: sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.status} != 'ok' THEN 1 ELSE 0 END), 0)`,
      lastSeen: sql<number>`MAX(${usageEvent.createdAt})`,
    })
    .from(usageEvent)
    .leftJoin(userTable, eq(userTable.id, usageEvent.userId))
    .where(and(gte(usageEvent.createdAt, since), sql`${usageEvent.userId} IS NOT NULL`))
    .groupBy(usageEvent.userId)
    .orderBy(desc(count()))
    .limit(limit)
    .offset(offset);
}

/** System-wide totals and per-action split across all users. */
export async function getSystemUsageSummary(db: Db, since: Date) {
  const [[userRow], perAction] = await Promise.all([
    db
      .select({
        uniqueUsers: sql<number>`COUNT(DISTINCT ${usageEvent.userId})`,
      })
      .from(usageEvent)
      .where(gte(usageEvent.createdAt, since)),
    db
      .select({
        action: usageEvent.action,
        events: count(),
        promptChars: sql<number>`COALESCE(SUM(${usageEvent.promptChars}), 0)`,
        responseChars: sql<number>`COALESCE(SUM(${usageEvent.responseChars}), 0)`,
        durationMs: sql<number>`COALESCE(SUM(${usageEvent.durationMs}), 0)`,
        errors: sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.status} != 'ok' THEN 1 ELSE 0 END), 0)`,
      })
      .from(usageEvent)
      .where(gte(usageEvent.createdAt, since))
      .groupBy(usageEvent.action),
  ]);

  const summed = perAction.reduce(
    (acc, row) => ({
      events: acc.events + Number(row.events ?? 0),
      promptChars: acc.promptChars + Number(row.promptChars ?? 0),
      responseChars: acc.responseChars + Number(row.responseChars ?? 0),
      durationMs: acc.durationMs + Number(row.durationMs ?? 0),
      errors: acc.errors + Number(row.errors ?? 0),
    }),
    { events: 0, promptChars: 0, responseChars: 0, durationMs: 0, errors: 0 },
  );

  return {
    totals: {
      ...summed,
      uniqueUsers: Number(userRow?.uniqueUsers ?? 0),
    },
    perAction,
  };
}

/**
 * Bucketed timeseries of event counts for the given window.
 * `bucketSeconds` is the bucket width; returned rows are sparse (no
 * zero-filling — the caller densifies if needed).
 */
export async function getUsageTimeseries(
  d1: D1Database,
  since: Date,
  bucketSeconds: number,
  userId?: string | null,
) {
  const startEpoch = Math.floor(since.getTime() / 1000);
  const args: unknown[] = [startEpoch, bucketSeconds, startEpoch];
  let userClause = "";
  if (userId) {
    userClause = " AND userId = ?4";
    args.push(userId);
  }
  const stmt = d1.prepare(
    `SELECT ((createdAt - ?1) / ?2) AS bucket, COUNT(*) AS events,
            COALESCE(SUM(promptChars), 0) AS promptChars,
            COALESCE(SUM(responseChars), 0) AS responseChars,
            COALESCE(SUM(durationMs), 0) AS durationMs,
            COALESCE(SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END), 0) AS errors
     FROM usage_event
     WHERE createdAt >= ?3${userClause}
     GROUP BY bucket
     ORDER BY bucket`,
  );
  const bound = stmt.bind(...args);
  const { results } = await bound.all<{
    bucket: number;
    events: number;
    promptChars: number;
    responseChars: number;
    durationMs: number;
    errors: number;
  }>();
  return results;
}

/**
 * Per-(action, model) usage breakdown ordered by event count descending.
 */
export async function getUsagePerModel(
  db: Db,
  since: Date,
  userId?: string | null,
  limit = 25,
): Promise<
  Array<{ action: string; model: string | null; events: number; errors: number }>
> {
  const baseConditions = [
    gte(usageEvent.createdAt, since),
    isNotNull(usageEvent.model),
    ne(usageEvent.model, ""),
  ];
  const where = userId
    ? and(eq(usageEvent.userId, userId), ...baseConditions)
    : and(...baseConditions);

  const rows = await db
    .select({
      action: usageEvent.action,
      model: usageEvent.model,
      events: count(),
      errors: sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.status} != 'ok' THEN 1 ELSE 0 END), 0)`,
    })
    .from(usageEvent)
    .where(where)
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
 * admin control plane. Aggregated in SQL so Worker memory stays bounded.
 */
export async function getByokUsage30d(
  db: Db,
  since: Date,
): Promise<ByokUsage30d> {
  const providerExpr = sql<string | null>`CASE WHEN json_valid(${usageEvent.metadata}) THEN json_extract(${usageEvent.metadata}, '$.provider') ELSE NULL END`;
  const hostExpr = sql<string | null>`CASE WHEN json_valid(${usageEvent.metadata}) THEN json_extract(${usageEvent.metadata}, '$.host') ELSE NULL END`;
  const audioExpr = sql<number>`CASE WHEN json_valid(${usageEvent.metadata}) AND CAST(COALESCE(json_extract(${usageEvent.metadata}, '$.audioSeconds'), 0) AS INTEGER) > 0 THEN CAST(json_extract(${usageEvent.metadata}, '$.audioSeconds') AS INTEGER) ELSE 0 END`;

  const [groupedRows, [totalsRow], modelRows] = await Promise.all([
    db
      .select({
        action: usageEvent.action,
        model: usageEvent.model,
        provider: providerExpr,
        host: hostExpr,
        events: count(),
      })
      .from(usageEvent)
      .where(
        and(
          gte(usageEvent.createdAt, since),
          inArray(usageEvent.action, [
            "completion",
            "stt_session",
            "ask_mic",
            "deepgram_key",
          ]),
        ),
      )
      .groupBy(usageEvent.action, usageEvent.model, providerExpr, hostExpr)
      .orderBy(desc(count()))
      .limit(500),
    db
      .select({
        completions30d: sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.action} = 'completion' THEN 1 ELSE 0 END), 0)`,
        sttSessions30d: sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.action} IN ('stt_session', 'ask_mic') THEN 1 ELSE 0 END), 0)`,
        audioSeconds30d: sql<number>`COALESCE(SUM(CASE WHEN ${usageEvent.action} IN ('stt_session', 'ask_mic', 'deepgram_key') THEN ${audioExpr} ELSE 0 END), 0)`,
        errorEvents30d: sql<number>`COALESCE(SUM(CASE WHEN ${ne(usageEvent.status, "ok")} THEN 1 ELSE 0 END), 0)`,
      })
      .from(usageEvent)
      .where(gte(usageEvent.createdAt, since)),
    db
      .select({
        model: usageEvent.model,
        action: usageEvent.action,
        events: count(),
      })
      .from(usageEvent)
      .where(and(gte(usageEvent.createdAt, since), isNotNull(usageEvent.model)))
      .groupBy(usageEvent.model, usageEvent.action)
      .orderBy(desc(count()))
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
