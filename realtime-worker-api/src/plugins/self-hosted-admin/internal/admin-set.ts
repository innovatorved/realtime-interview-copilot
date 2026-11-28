/** Admin allow-list resolver.
 *
 *  Strictly env-defined admins only (`ADMIN_EMAILS` + primary admin).
 *  Runtime database admin overrides are disabled so only configured
 *  admins can access the dashboard or sign in as admin. */

const PRIMARY_ADMIN_EMAIL = "admin@vedgupta.in";

export function createAdminSet(envAdmins: Set<string>) {
  const allowed = new Set(envAdmins);
  allowed.add(PRIMARY_ADMIN_EMAIL);

  function invalidateAdminSetCache() {
    /* no-op: env-only admin set is immutable at runtime */
  }

  async function isAdmin(email: string): Promise<boolean> {
    return allowed.has(email.trim().toLowerCase());
  }

  return { isAdmin, invalidateAdminSetCache };
}
