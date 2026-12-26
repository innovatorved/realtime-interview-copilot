/** Public types re-exported from the plugin entry point. */

import type { DrizzleD1Database } from "drizzle-orm/d1";
import type * as schemaTypes from "../../db/schema";
import type { createRequireAdminMiddleware } from "./middleware";

export type AuditEventType =
  | "user_signed_up"
  | "user_signed_in"
  | "user_signed_out"
  | "user_profile_updated"
  | "user_email_verified"
  | "user_banned"
  | "user_unbanned"
  | "user_deleted"
  | "user_approved"
  | "user_approval_revoked"
  | "session_created"
  | "session_revoked"
  | "sessions_revoked_all"
  | "password_changed"
  | "password_reset_requested"
  | "password_reset_completed"
  | "security_blocked"
  | "security_rate_limited"
  | "security_disposable_email"
  | "security_credential_stuffing"
  | "admin_action";

export interface SelfHostedAdminOptions {
  getDb: () => DrizzleD1Database<typeof schemaTypes>;
  d1: D1Database;
  env?: import("../../env").Env;
  adminEmails: string[];
  waitUntil?: (promise: Promise<unknown>) => void;
}

/** Internal helpers passed to every endpoint group. */
export interface AdminDeps {
  opts: SelfHostedAdminOptions;
  isAdmin: (email: string) => Promise<boolean>;
  requireAdmin: ReturnType<typeof createRequireAdminMiddleware>;
  recordAudit: (params: {
    eventType: AuditEventType;
    userId?: string | null;
    userEmail?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
}
