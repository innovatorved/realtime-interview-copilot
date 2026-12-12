/** Single source of truth for parsing ADMIN_EMAILS across auth, middleware, and SSO. */

const DEFAULT_PRIMARY_ADMIN = "admin@vedgupta.in";

export function parseAdminEmails(raw: string | undefined): string[] {
  const parsed = (raw ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);
  if (!parsed.includes(DEFAULT_PRIMARY_ADMIN)) {
    parsed.push(DEFAULT_PRIMARY_ADMIN);
  }
  return parsed;
}

export function isEnvAdminEmail(
  email: string | null | undefined,
  rawAdminEmails: string | undefined,
): boolean {
  const normalized = email?.trim().toLowerCase();
  if (!normalized) return false;
  return parseAdminEmails(rawAdminEmails).includes(normalized);
}
