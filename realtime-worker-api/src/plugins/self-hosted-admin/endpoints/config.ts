/** Admin allow-list management (/self-hosted-admin/admins). */

import { eq } from "drizzle-orm";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { adminConfig } from "../../../db/schema";
import { adminSetDbAdminsSchema, adminSignupSettingsSchema } from "../schemas";
import type { AdminDeps } from "../types";

export function configEndpoints(deps: AdminDeps) {
  const { envAdmins, invalidateAdminSetCache, isAdmin, opts, recordAudit } = deps;
  return {
    adminListAdmins: createAuthEndpoint(
      "/self-hosted-admin/admins",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        const db = opts.getDb();
        const [row] = await db
          .select({ value: adminConfig.value })
          .from(adminConfig)
          .where(eq(adminConfig.key, "admin_emails"));
        const dbAdmins = (row?.value ?? "")
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        return ctx.json({
          envAdmins: Array.from(envAdmins).sort(),
          dbAdmins: dbAdmins.sort(),
          effective: Array.from(new Set([...envAdmins, ...dbAdmins])).sort(),
        });
      },
    ),

    adminSetDbAdmins: createAuthEndpoint(
      "/self-hosted-admin/admins",
      {
        method: "POST",
        use: [sessionMiddleware],
        body: adminSetDbAdminsSchema,
      },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        if (!(await isAdmin(adminEmail))) throw new APIError("FORBIDDEN");
        const db = opts.getDb();
        const { emails } = ctx.body;

        const next = new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean));
        if (envAdmins.size === 0 && !next.has(adminEmail.toLowerCase())) {
          throw new APIError("BAD_REQUEST", {
            message:
              "You must keep yourself in the admin list when no env-level admins are configured.",
          });
        }

        const value = Array.from(next).sort().join(",");
        const now = new Date();
        await db
          .insert(adminConfig)
          .values({ key: "admin_emails", value, updatedAt: now })
          .onConflictDoUpdate({
            target: adminConfig.key,
            set: { value, updatedAt: now },
          });

        invalidateAdminSetCache();

        await recordAudit({
          eventType: "admin_action",
          userEmail: adminEmail,
          metadata: { action: "set_admin_emails", count: next.size, adminEmail },
        });

        return ctx.json({ ok: true, dbAdmins: Array.from(next).sort() });
      },
    ),

    adminGetSignupSettings: createAuthEndpoint(
      "/self-hosted-admin/signup-settings",
      { method: "GET", use: [sessionMiddleware] },
      async (ctx) => {
        if (!(await isAdmin(ctx.context.session.user.email)))
          throw new APIError("FORBIDDEN");
        const db = opts.getDb();
        const [row] = await db
          .select({ value: adminConfig.value })
          .from(adminConfig)
          .where(eq(adminConfig.key, "auto_approve_signups"))
          .limit(1);
        const autoApproveSignups =
          row?.value === "true" || row?.value === "1";
        return ctx.json({ autoApproveSignups });
      },
    ),

    adminSetSignupSettings: createAuthEndpoint(
      "/self-hosted-admin/signup-settings",
      {
        method: "POST",
        use: [sessionMiddleware],
        body: adminSignupSettingsSchema,
      },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        if (!(await isAdmin(adminEmail))) throw new APIError("FORBIDDEN");
        const db = opts.getDb();
        const { autoApproveSignups } = ctx.body;
        const value = autoApproveSignups ? "true" : "false";
        const now = new Date();
        await db
          .insert(adminConfig)
          .values({ key: "auto_approve_signups", value, updatedAt: now })
          .onConflictDoUpdate({
            target: adminConfig.key,
            set: { value, updatedAt: now },
          });

        await recordAudit({
          eventType: "admin_action",
          userEmail: adminEmail,
          metadata: {
            action: "set_auto_approve_signups",
            autoApproveSignups,
            adminEmail,
          },
        });

        return ctx.json({ ok: true, autoApproveSignups });
      },
    ),
  };
}
