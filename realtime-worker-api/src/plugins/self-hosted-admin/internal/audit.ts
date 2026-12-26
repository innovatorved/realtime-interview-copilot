/** Audit event writer — forwards all audit events directly to PostHog
 *  (zero D1 writes). */

import { capturePostHogAuditEvent } from "../../../lib/posthog-audit";
import type { Env } from "../../../env";
import type { AuditEventType } from "../types";

export function createRecordAudit(
  env?: Env,
  waitUntil?: (promise: Promise<unknown>) => void,
) {
  return async function recordAudit(params: {
    eventType: AuditEventType;
    userId?: string | null;
    userEmail?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  }) {
    const promise = capturePostHogAuditEvent(env, params);
    if (waitUntil) {
      waitUntil(promise);
      return;
    }
    await promise;
  };
}
