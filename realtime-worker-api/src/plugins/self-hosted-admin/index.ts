/**
 * self-hosted-admin — A Better Auth plugin that replicates Better Auth
 * Infrastructure features (dash + sentinel + audit logs) entirely
 * self-hosted on Cloudflare Workers + D1.
 */

import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
} from "better-auth/api";
import { eq } from "drizzle-orm";
import adminCfg from "../../config.json";
import { user } from "../../db/schema";
import { getClientIpFromHeaders } from "../../lib/ip";
import { getUserAgentStr, isDisposableEmail } from "./helpers";
import {
  createRecordAudit,
  createRecordSecurity,
} from "./internal/audit";
import { createCheckRateLimit } from "./internal/rate-limit";
import { createAdminSet } from "./internal/admin-set";
import { announcementEndpoints } from "./endpoints/announcements";
import { auditEndpoints } from "./endpoints/audit";
import { cleanupEndpoints } from "./endpoints/cleanup";
import { configEndpoints } from "./endpoints/config";
import { dashboardEndpoints } from "./endpoints/dashboard";
import { exportsEndpoints } from "./endpoints/exports";
import { importantEventsEndpoints } from "./endpoints/important-events";
import { liveSessionEndpoints } from "./endpoints/live-sessions";
import { sessionEndpoints } from "./endpoints/sessions";
import { usageEndpoints } from "./endpoints/usage";
import { userEndpoints } from "./endpoints/users";
import type { AdminDeps, SelfHostedAdminOptions } from "./types";

export type {
  AuditEventType,
  SecurityAction,
  SecurityEventType,
  SelfHostedAdminOptions,
} from "./types";

export const selfHostedAdmin = (opts: SelfHostedAdminOptions) => {
  const maxLogins =
    opts.sentinel?.maxLoginAttemptsPerHour ??
    adminCfg.sentinel.rateLimits.maxLoginAttemptsPerHour;
  const maxSignups =
    opts.sentinel?.maxSignupsPerHour ??
    adminCfg.sentinel.rateLimits.maxSignupsPerHour;
  const blockDisposable = opts.sentinel?.blockDisposableEmails !== false;
  const envAdmins = new Set(opts.adminEmails.map((e) => e.toLowerCase()));

  const recordAudit = createRecordAudit(opts.getDb);
  const recordSecurity = createRecordSecurity(opts.getDb);
  const checkRateLimit = createCheckRateLimit(opts.getDb, opts.d1);
  const { isAdmin, invalidateAdminSetCache } = createAdminSet(envAdmins, opts.getDb);

  const deps: AdminDeps = {
    opts,
    envAdmins,
    isAdmin,
    invalidateAdminSetCache,
    recordAudit,
  };

  return {
    id: "self-hosted-admin",

    schema: {
      user: {
        fields: {
          role: { type: "string", required: false, defaultValue: "user" },
          isBanned: { type: "boolean", required: false, defaultValue: false },
          banReason: { type: "string", required: false },
          lastActiveAt: { type: "date", required: false },
        },
      },
      auditEvent: {
        fields: {
          eventType: { type: "string" },
          userId: {
            type: "string",
            required: false,
            references: { model: "user", field: "id", onDelete: "set null" },
          },
          userEmail: { type: "string", required: false },
          ipAddress: { type: "string", required: false },
          userAgent: { type: "string", required: false },
          metadata: { type: "string", required: false },
          createdAt: {
            type: "date",
            required: false,
            defaultValue: () => new Date(),
          },
        },
      },
      securityEvent: {
        fields: {
          eventType: { type: "string" },
          ipAddress: { type: "string", required: false },
          userEmail: { type: "string", required: false },
          action: { type: "string" },
          metadata: { type: "string", required: false },
          createdAt: {
            type: "date",
            required: false,
            defaultValue: () => new Date(),
          },
        },
      },
      rateLimitEntry: {
        modelName: "rate_limit",
        fields: {
          key: { type: "string" },
          count: { type: "number" },
          windowStart: { type: "date" },
          expiresAt: { type: "date" },
        },
      },
    },

    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === "/sign-up/email",
          handler: createAuthMiddleware(async (ctx) => {
            const body = ctx.body as { email?: string } | undefined;
            const email = body?.email;
            const ip = getClientIpFromHeaders(ctx.headers);

            if (email && blockDisposable && isDisposableEmail(email)) {
              await recordSecurity({
                eventType: "disposable_email",
                ipAddress: ip,
                userEmail: email,
                action: "block",
                metadata: { email },
              });
              throw new APIError("BAD_REQUEST", {
                message: "Disposable email addresses are not allowed.",
              });
            }

            if (ip && maxSignups > 0) {
              const rl = await checkRateLimit(`signup:${ip}`, maxSignups);
              if (!rl.allowed) {
                await recordSecurity({
                  eventType: "velocity_exceeded",
                  ipAddress: ip,
                  userEmail: email ?? null,
                  action: "block",
                  metadata: { type: "signup", count: rl.count },
                });
                throw new APIError("TOO_MANY_REQUESTS", {
                  message: "Too many sign-up attempts. Try again later.",
                });
              }
            }
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const ip = getClientIpFromHeaders(ctx.headers);
            const loginEmail = (ctx.body as { email?: string } | undefined)?.email;

            if (ip && maxLogins > 0) {
              const rl = await checkRateLimit(`login:${ip}`, maxLogins);
              if (!rl.allowed) {
                await recordSecurity({
                  eventType: "credential_stuffing",
                  ipAddress: ip,
                  userEmail: loginEmail ?? null,
                  action: "block",
                  metadata: { type: "login", count: rl.count },
                });
                throw new APIError("TOO_MANY_REQUESTS", {
                  message:
                    "Too many login attempts. Please wait before trying again.",
                });
              }
            }

            if (loginEmail) {
              const db = opts.getDb();
              const [targetUser] = await db
                .select({ isBanned: user.isBanned, banReason: user.banReason })
                .from(user)
                .where(eq(user.email, loginEmail));
              if (targetUser?.isBanned) {
                await recordAudit({
                  eventType: "security_blocked",
                  userEmail: loginEmail,
                  ipAddress: ip,
                  metadata: {
                    reason: "banned",
                    banReason: targetUser.banReason,
                  },
                });
                throw new APIError("FORBIDDEN", {
                  message: "This account has been suspended.",
                });
              }
            }
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === "/sign-up/email",
          handler: createAuthMiddleware(async (ctx) => {
            const s = ctx.context.newSession;
            if (s) {
              await recordAudit({
                eventType: "user_signed_up",
                userId: s.user.id,
                userEmail: s.user.email,
                ipAddress: getClientIpFromHeaders(ctx.headers),
                userAgent: getUserAgentStr(ctx.headers),
              });
            }
          }),
        },
        {
          matcher: (ctx) =>
            ctx.path === "/sign-in/email" ||
            Boolean(
              ctx.path?.startsWith("/oauth2/callback/") ||
                ctx.path?.startsWith("/callback/"),
            ),
          handler: createAuthMiddleware(async (ctx) => {
            const s = ctx.context.newSession;
            if (s) {
              const db = opts.getDb();
              const sessionUser = s.user as {
                id: string;
                email: string;
                role?: string | null;
                isBanned?: boolean | null;
                banned?: boolean | null;
              };

              let isBanned =
                sessionUser.isBanned === true || sessionUser.banned === true;
              let banReason: string | null = null;

              try {
                const [targetUser] = await db
                  .select({
                    isBanned: user.isBanned,
                    banReason: user.banReason,
                  })
                  .from(user)
                  .where(eq(user.id, s.user.id));
                if (targetUser?.isBanned) {
                  isBanned = true;
                  banReason = targetUser.banReason ?? null;
                }
              } catch {
                /* fall back to sessionUser fields */
              }

              const baseURL = (
                opts.env?.BETTER_AUTH_URL ||
                ctx.context.baseURL?.replace(/\/api\/auth\/?$/, "") ||
                "https://realtime-worker-api-prod.vedgupta.in"
              ).replace(/\/$/, "");

              if (isBanned) {
                await recordAudit({
                  eventType: "security_blocked",
                  userId: s.user.id,
                  userEmail: s.user.email,
                  ipAddress: getClientIpFromHeaders(ctx.headers),
                  userAgent: getUserAgentStr(ctx.headers),
                  metadata: { reason: "banned", banReason },
                });
                try {
                  await ctx.context.internalAdapter.deleteSession(
                    s.session.token,
                  );
                } catch {
                  /* ignore */
                }
                throw ctx.redirect(
                  `${baseURL}/api/sso/desktop/complete?error=access_denied&error_description=${encodeURIComponent("This account has been suspended.")}`,
                );
              }

              await recordAudit({
                eventType: "user_signed_in",
                userId: s.user.id,
                userEmail: s.user.email,
                ipAddress: getClientIpFromHeaders(ctx.headers),
                userAgent: getUserAgentStr(ctx.headers),
              });
              try {
                await db
                  .update(user)
                  .set({ lastActiveAt: new Date() })
                  .where(eq(user.id, s.user.id));
              } catch {
                /* non-critical */
              }
              invalidateAdminSetCache();
            } else if (ctx.context.returned instanceof APIError) {
              await recordAudit({
                eventType: "security_blocked",
                userEmail:
                  (ctx.body as { email?: string } | undefined)?.email ?? null,
                ipAddress: getClientIpFromHeaders(ctx.headers),
                userAgent: getUserAgentStr(ctx.headers),
                metadata: { reason: "failed_login" },
              });
            }
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            await recordAudit({
              eventType: "user_signed_out",
              ipAddress: getClientIpFromHeaders(ctx.headers),
              userAgent: getUserAgentStr(ctx.headers),
            });
          }),
        },
      ],
    },

    endpoints: {
      ...dashboardEndpoints(deps),
      ...userEndpoints(deps),
      ...sessionEndpoints(deps),
      ...auditEndpoints(deps),
      ...configEndpoints(deps),
      ...exportsEndpoints(deps),
      ...usageEndpoints(deps),
      ...liveSessionEndpoints(deps),
      ...importantEventsEndpoints(deps),
      ...announcementEndpoints(deps),
      ...cleanupEndpoints(deps),
    },
  } satisfies BetterAuthPlugin;
};
