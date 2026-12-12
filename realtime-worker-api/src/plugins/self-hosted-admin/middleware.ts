/** Shared admin authorization middleware for self-hosted-admin endpoints. */

import { APIError, createAuthMiddleware } from "better-auth/api";

export function createRequireAdminMiddleware(
  isAdmin: (email: string) => Promise<boolean>,
) {
  return createAuthMiddleware(async (ctx) => {
    const email = ctx.context.session?.user?.email;
    if (!email || !(await isAdmin(email))) {
      throw new APIError("FORBIDDEN", { message: "Not an admin" });
    }
  });
}
