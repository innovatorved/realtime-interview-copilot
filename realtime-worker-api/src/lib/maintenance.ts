/** Shared DB maintenance invoked by admin POST and Cron Trigger. */

import { lt } from "drizzle-orm";
import { getDb } from "../db";
import { rateLimitEntry, session } from "../db/schema";
import type { Env } from "../env";

export async function runScheduledMaintenance(env: Env) {
  const db = getDb(env);
  const now = new Date();

  await Promise.all([
    db.delete(rateLimitEntry).where(lt(rateLimitEntry.expiresAt, now)),
    db.delete(session).where(lt(session.expiresAt, now)),
  ]);

  return { cleanedAt: now.toISOString() };
}
