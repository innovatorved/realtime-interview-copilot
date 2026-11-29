/** Shared DB maintenance invoked by admin POST and Cron Trigger. */

import type { DrizzleD1Database } from "drizzle-orm/d1";
import { lt } from "drizzle-orm";
import { getDb } from "../db";
import { rateLimitEntry, session, verification } from "../db/schema";
import type * as schemaTypes from "../db/schema";
import type { Env } from "../env";

export async function runDbMaintenance(
  db: DrizzleD1Database<typeof schemaTypes>,
) {
  const now = new Date();

  await Promise.all([
    db.delete(rateLimitEntry).where(lt(rateLimitEntry.expiresAt, now)),
    db.delete(session).where(lt(session.expiresAt, now)),
    db.delete(verification).where(lt(verification.expiresAt, now)),
  ]);

  return { cleanedAt: now.toISOString() };
}

export async function runScheduledMaintenance(env: Env) {
  return runDbMaintenance(getDb(env));
}
