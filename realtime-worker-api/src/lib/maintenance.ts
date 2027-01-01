/** Shared DB maintenance invoked by admin POST and Cron Trigger. */

import { lt } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { getDb } from "../db";
import type * as schemaTypes from "../db/schema";
import { session, usageEvent, verification } from "../db/schema";
import type { Env } from "../env";
import { USAGE_WINDOW_MS } from "../plugins/self-hosted-admin/constants";

export const USAGE_EVENT_RETENTION_MS = USAGE_WINDOW_MS["90d"];

export async function runDbMaintenance(
  db: DrizzleD1Database<typeof schemaTypes>,
) {
  const now = new Date();
  const usageCutoff = new Date(now.getTime() - USAGE_EVENT_RETENTION_MS);

  await Promise.all([
    db.delete(session).where(lt(session.expiresAt, now)),
    db.delete(verification).where(lt(verification.expiresAt, now)),
    db.delete(usageEvent).where(lt(usageEvent.createdAt, usageCutoff)),
  ]);

  return { cleanedAt: now.toISOString() };
}

export async function runScheduledMaintenance(env: Env) {
  return runDbMaintenance(getDb(env));
}
