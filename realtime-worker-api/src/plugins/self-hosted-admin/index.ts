/**
 * self-hosted-admin — A Better Auth plugin providing the admin control plane
 * and audit logs entirely self-hosted on Cloudflare Workers + D1.
 */

import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { eq } from "drizzle-orm";
import { user } from "../../db/schema";
import { getClientIpFromHeaders } from "../../lib/ip";
import { announcementEndpoints } from "./endpoints/announcements";
import { auditEndpoints } from "./endpoints/audit";
import { cleanupEndpoints } from "./endpoints/cleanup";
import { configEndpoints } from "./endpoints/config";
import { dashboardEndpoints } from "./endpoints/dashboard";
import { exportsEndpoints } from "./endpoints/exports";
import { importantEventsEndpoints } from "./endpoints/important-events";
import { sessionEndpoints } from "./endpoints/sessions";
import { usageEndpoints } from "./endpoints/usage";
import { userEndpoints } from "./endpoints/users";
import { getUserAgentStr } from "./helpers";
import { createAdminSet } from "./internal/admin-set";
import { createRecordAudit } from "./internal/audit";
import { createRequireAdminMiddleware } from "./middleware";
import type { AdminDeps, SelfHostedAdminOptions } from "./types";

export const selfHostedAdmin = (opts: SelfHostedAdminOptions) => {
  const envAdmins = new Set(opts.adminEmails.map((e) => e.toLowerCase()));

  const recordAudit = createRecordAudit(opts.env, opts.waitUntil);
  const { isAdmin } = createAdminSet(envAdmins);
  const signOutUserByHeaders = new WeakMap<
    Headers,
    { userId: string; userEmail?: string | null }
  >();

  const deps: AdminDeps = {
    opts,
    isAdmin,
    requireAdmin: createRequireAdminMiddleware(isAdmin),
    recordAudit,
  };

  return {
    id: "self-hosted-admin",

    schema: {
      user: {
        fields: {
          role: {
            type: "string",
            required: false,
            defaultValue: "user",
            input: false,
          },
          isBanned: {
            type: "boolean",
            required: false,
            defaultValue: false,
            input: false,
          },
          banReason: { type: "string", required: false, input: false },
          lastActiveAt: { type: "date", required: false, input: false },
        },
      },
    },

    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            if (!ctx.headers) return;
            try {
              const session =
                ctx.context.session ?? (await getSessionFromCtx(ctx));
              if (session?.user?.id) {
                signOutUserByHeaders.set(ctx.headers, {
                  userId: session.user.id,
                  userEmail: session.user.email ?? null,
                });
              }
            } catch {
              /* best-effort attribution; never block sign-out */
            }
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) =>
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
              const updateLastActive = (async () => {
                try {
                  await db
                    .update(user)
                    .set({ lastActiveAt: new Date() })
                    .where(eq(user.id, s.user.id));
                } catch {
                  /* non-critical */
                }
              })();
              if (opts.waitUntil) {
                opts.waitUntil(updateLastActive);
              } else {
                await updateLastActive;
              }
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
            const stashed = ctx.headers
              ? signOutUserByHeaders.get(ctx.headers)
              : undefined;
            if (ctx.headers) signOutUserByHeaders.delete(ctx.headers);
            const fallbackUser = ctx.context.session?.user;
            await recordAudit({
              eventType: "user_signed_out",
              userId: stashed?.userId ?? fallbackUser?.id ?? null,
              userEmail: stashed?.userEmail ?? fallbackUser?.email ?? null,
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
      ...importantEventsEndpoints(deps),
      ...announcementEndpoints(deps),
      ...cleanupEndpoints(deps),
    },
  } satisfies BetterAuthPlugin;
};
