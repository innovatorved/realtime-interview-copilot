/** Runtime system config endpoints (/self-hosted-admin/signup-settings). */

import { eq } from "drizzle-orm";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { adminConfig } from "../../../db/schema";
import { adminSignupSettingsSchema } from "../schemas";
import type { AdminDeps } from "../types";

export function configEndpoints(deps: AdminDeps) {
  const { isAdmin, opts, recordAudit } = deps;
  return {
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
