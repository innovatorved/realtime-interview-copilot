/**
 * Shared `Env` shape for every worker route + plugin.
 */
export interface Env {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  /** Comma-separated emails allowed to use /api/auth/self-hosted-admin/* (self-hosted dashboard). */
  ADMIN_EMAILS?: string;
  /** VedGupta SSO base URL (defaults to https://sso.vedgupta.in). */
  SSO_BASE_URL?: string;
  /** OAuth 2.1 client_id registered on sso.vedgupta.in. */
  SSO_CLIENT_ID?: string;
  /** Optional confidential client secret if configured on sso.vedgupta.in. */
  SSO_CLIENT_SECRET?: string;
  /** Cloudflare Service Binding to vedgupta-sso worker for zero-hop token exchange. */
  SSO_SERVICE?: Fetcher;
  DB: D1Database;
  /** General-purpose KV namespace for the worker (see src/kv-keys.ts). */
  CONFIG_KV?: KVNamespace;
  /** Cloudflare built-in rate limiter. */
  COMPLETION_LIMITER?: {
    limit: (opts: { key: string }) => Promise<{ success: boolean }>;
  };
}
