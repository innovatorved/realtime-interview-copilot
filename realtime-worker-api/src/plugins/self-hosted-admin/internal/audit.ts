/** Audit event writer — factory takes the db handle and returns a
 *  closure-style recorder so callers don't have to thread the db through. */

import { auditEvent } from "../../../db/schema";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type * as schemaTypes from "../../../db/schema";
import type { AuditEventType } from "../types";

type DbHandle = DrizzleD1Database<typeof schemaTypes>;

export function createRecordAudit(getDb: () => DbHandle) {
  return async function recordAudit(params: {
    eventType: AuditEventType;
    userId?: string | null;
    userEmail?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  }) {
    try {
      const db = getDb();
      await db.insert(auditEvent).values({
        id: crypto.randomUUID(),
        eventType: params.eventType,
        userId: params.userId ?? null,
        userEmail: params.userEmail ?? null,
        ipAddress: params.ipAddress ?? null,
        userAgent: params.userAgent ?? null,
        metadata: params.metadata ? JSON.stringify(params.metadata) : null,
        createdAt: new Date(),
      });
    } catch (e) {
      console.error("[SelfHostedAdmin] audit write failed:", e);
    }
  };
}
