/** /api/announcements/* — banners, popups, dismissals, acks. */

import { and, desc, eq, gte, isNull, lte, or } from "drizzle-orm";
import { getDb } from "../db";
import { appAnnouncement, appAnnouncementDismissal } from "../db/schema";
import type { Env } from "../env";
import { chunkArray } from "../lib/collections";
import { jsonResponse } from "../lib/http";
import { SAFE_RESOURCE_ID_RE } from "../lib/ids";
import {
  authErrorResponse,
  getAuthenticatedUserAllowPending,
  isAuthed,
} from "../middleware/auth";

const ANNOUNCEMENT_KIND_VALUES = new Set(["banner", "popup", "toast"]);

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const m = raw
    .trim()
    .match(
      /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/,
    );
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".") : [],
  };
}

/** Returns true when `current` is strictly older than `target` (e.g. 0.24.0 < 0.24.1, 0.25.0-beta.1 < 0.25.0). */
export function isVersionBelow(current: string, target: string): boolean {
  const a = parseSemver(current);
  const b = parseSemver(target);
  if (!a || !b) return true;
  if (a.major !== b.major) return a.major < b.major;
  if (a.minor !== b.minor) return a.minor < b.minor;
  if (a.patch !== b.patch) return a.patch < b.patch;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return false;
  if (a.prerelease.length > 0 && b.prerelease.length === 0) return true;
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return false;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return true;
    if (bi === undefined) return false;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) < Number(bi);
    if (aNum !== bNum) return aNum;
    return ai < bi;
  }
  return false;
}

export function normalizePlatform(
  raw: string | null | undefined,
): "macos" | "windows" | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === "darwin" || v === "macos" || v === "mac") return "macos";
  if (v === "win32" || v === "windows" || v === "win") return "windows";
  return null;
}

function detectPlatformFromUserAgent(
  ua: string | null,
): "macos" | "windows" | null {
  if (!ua) return null;
  if (/Macintosh|Mac OS X|macOS/i.test(ua)) return "macos";
  if (/Windows|Win64|Win32/i.test(ua)) return "windows";
  return null;
}

export async function handleActiveAnnouncements(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  // Approved users get the full set; pending users are shown announcements
  // too because the "your account is being reviewed" notice still applies
  // to them. Banned users are blocked.
  const authResult = await getAuthenticatedUserAllowPending(request, env);
  if (!isAuthed(authResult)) return authErrorResponse(authResult.error);
  const user = authResult;

  void ctx;

  const url = new URL(request.url);
  const kindRaw = url.searchParams.get("kind");
  const filterKind =
    kindRaw && ANNOUNCEMENT_KIND_VALUES.has(kindRaw) ? kindRaw : null;
  const clientAppVersion = url.searchParams.get("appVersion")?.trim() || null;
  const clientPlatform =
    normalizePlatform(url.searchParams.get("platform")) ??
    detectPlatformFromUserAgent(request.headers.get("User-Agent"));

  const now = new Date();
  const db = getDb(env);

  const conditions = [eq(appAnnouncement.status, "active")];
  if (filterKind) conditions.push(eq(appAnnouncement.kind, filterKind));

  // Time window: a row matches when `startsAt IS NULL OR startsAt <= now`
  // AND `expiresAt IS NULL OR expiresAt > now`.
  const startsCondition = or(
    isNull(appAnnouncement.startsAt),
    lte(appAnnouncement.startsAt, now),
  );
  if (startsCondition) conditions.push(startsCondition);
  const expiresCondition = or(
    isNull(appAnnouncement.expiresAt),
    gte(appAnnouncement.expiresAt, now),
  );
  if (expiresCondition) conditions.push(expiresCondition);

  conditions.push(isNull(appAnnouncementDismissal.announcementId));

  const candidates = await db
    .select({
      id: appAnnouncement.id,
      kind: appAnnouncement.kind,
      severity: appAnnouncement.severity,
      title: appAnnouncement.title,
      body: appAnnouncement.body,
      ctaLabel: appAnnouncement.ctaLabel,
      ctaUrl: appAnnouncement.ctaUrl,
      audience: appAnnouncement.audience,
      targetUserIds: appAnnouncement.targetUserIds,
      status: appAnnouncement.status,
      dismissable: appAnnouncement.dismissable,
      belowAppVersion: appAnnouncement.belowAppVersion,
      targetPlatform: appAnnouncement.targetPlatform,
      startsAt: appAnnouncement.startsAt,
      expiresAt: appAnnouncement.expiresAt,
      createdAt: appAnnouncement.createdAt,
      updatedAt: appAnnouncement.updatedAt,
    })
    .from(appAnnouncement)
    .leftJoin(
      appAnnouncementDismissal,
      and(
        eq(appAnnouncementDismissal.announcementId, appAnnouncement.id),
        eq(appAnnouncementDismissal.userId, user.id),
      ),
    )
    .where(and(...conditions))
    .orderBy(desc(appAnnouncement.createdAt))
    .limit(200);

  // Filter by audience and optional app version ceiling in JS.
  // If `belowAppVersion` is set:
  //   - Older clients that don't send `appVersion` still see the banner.
  //   - Clients on `>= belowAppVersion` have it hidden automatically.
  const targeted = candidates.filter((a) => {
    if (a.belowAppVersion && clientAppVersion) {
      if (!isVersionBelow(clientAppVersion, a.belowAppVersion)) return false;
    }
    if (a.targetPlatform && a.targetPlatform !== "all") {
      if (!clientPlatform || clientPlatform !== a.targetPlatform) return false;
    }
    if (a.audience === "all") return true;
    if (a.audience === "users") {
      try {
        const ids = JSON.parse(a.targetUserIds ?? "[]");
        return Array.isArray(ids) && ids.includes(user.id);
      } catch {
        return false;
      }
    }
    return false;
  });

  return jsonResponse({
    announcements: targeted.map(serializeAnnouncement),
  });
}

export async function handleDismissAnnouncement(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  id: string,
): Promise<Response> {
  const authResult = await getAuthenticatedUserAllowPending(request, env);
  if (!isAuthed(authResult)) return authErrorResponse(authResult.error);
  const user = authResult;

  void ctx;

  if (!SAFE_RESOURCE_ID_RE.test(id)) {
    return jsonResponse({ error: "Invalid announcement id" }, 400);
  }

  const db = getDb(env);

  const [row] = await db
    .select({
      id: appAnnouncement.id,
      dismissable: appAnnouncement.dismissable,
      audience: appAnnouncement.audience,
      targetUserIds: appAnnouncement.targetUserIds,
    })
    .from(appAnnouncement)
    .where(eq(appAnnouncement.id, id))
    .limit(1);

  if (!row) return jsonResponse({ error: "Announcement not found" }, 404);
  if (row.audience === "users") {
    let allowed = false;
    try {
      const targetIds = JSON.parse(row.targetUserIds ?? "[]");
      allowed = Array.isArray(targetIds) && targetIds.includes(user.id);
    } catch {
      allowed = false;
    }
    if (!allowed) {
      return jsonResponse({ error: "Announcement not found" }, 404);
    }
  }
  if (!row.dismissable) {
    return jsonResponse(
      { error: "This announcement cannot be dismissed" },
      403,
    );
  }

  // INSERT OR IGNORE — duplicate dismissals must be a no-op.
  // Raw D1 prepare is deliberate here (matches the legacy pattern); the
  // ORM equivalent would change the generated SQL string and break strict
  // behavior preservation.
  await env.DB.prepare(
    `INSERT OR IGNORE INTO app_announcement_dismissal
       (announcementId, userId, dismissedAt) VALUES (?1, ?2, ?3)`,
  )
    .bind(id, user.id, Math.floor(Date.now() / 1000))
    .run();

  return jsonResponse({ ok: true });
}

export async function handleAckAnnouncement(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
  id: string,
): Promise<Response> {
  // Zero-D1 compatibility no-op for older desktop clients; announcement
  // analytics are now captured directly in PostHog.
  if (!SAFE_RESOURCE_ID_RE.test(id)) {
    return jsonResponse({ error: "Invalid announcement id" }, 400);
  }

  return jsonResponse({ ok: true });
}

function serializeAnnouncement(row: {
  id: string;
  kind: string;
  severity: string;
  title: string | null;
  body: string;
  ctaLabel: string | null;
  ctaUrl: string | null;
  audience: string;
  status: string;
  dismissable: number;
  belowAppVersion: string | null;
  targetPlatform: string | null;
  startsAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  const toIso = (d: Date | null | undefined) =>
    d
      ? d instanceof Date
        ? d.toISOString()
        : new Date(d).toISOString()
      : null;
  return {
    id: row.id,
    kind: row.kind,
    severity: row.severity,
    title: row.title,
    body: row.body,
    ctaLabel: row.ctaLabel,
    ctaUrl: row.ctaUrl,
    audience: row.audience,
    status: row.status,
    dismissable: Boolean(row.dismissable),
    belowAppVersion: row.belowAppVersion,
    targetPlatform: row.targetPlatform,
    startsAt: toIso(row.startsAt),
    expiresAt: toIso(row.expiresAt),
    createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(row.updatedAt) ?? new Date().toISOString(),
  };
}
