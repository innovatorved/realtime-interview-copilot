/** Admin-triggered cleanup of expired rate-limit, verification, and auth-session rows. */

import { createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { runDbMaintenance } from "../../../lib/maintenance";
import type { AdminDeps } from "../types";

export function cleanupEndpoints(deps: AdminDeps) {
  const { requireAdmin, opts, recordAudit } = deps;
  return {
    adminCleanup: createAuthEndpoint(
      "/self-hosted-admin/cleanup",
      { method: "POST", use: [sessionMiddleware, requireAdmin] },
      async (ctx) => {
        const adminEmail = ctx.context.session.user.email;
        const db = opts.getDb();
        const { cleanedAt } = await runDbMaintenance(db);

        await recordAudit({
          eventType: "admin_action",
          userEmail: adminEmail,
          metadata: { action: "cleanup", timestamp: cleanedAt },
        });
        return ctx.json({ ok: true, cleanedAt });
      },
    ),
  };
}
