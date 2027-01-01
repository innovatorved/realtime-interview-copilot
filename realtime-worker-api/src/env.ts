/**
 * Shared `Env` shape for every worker route + plugin.
 */
export interface Env {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  /** Optional non-production flag ("true") allowing http://localhost:3000 and http://localhost:3001 origins. Must remain unset in production. */
  ALLOW_LOCAL_DEV_ORIGINS?: string;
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
  /** PostHog project ingestion key (phc_...) for server-side audit event capture. */
  POSTHOG_API_KEY?: string;
  /** PostHog ingestion host (e.g. https://eu.i.posthog.com). */
  POSTHOG_HOST?: string;
  /** PostHog personal API key (phx_...) with query:read scope for Admin Console HogQL queries. */
  POSTHOG_PERSONAL_API_KEY?: string;
  /** PostHog numeric project ID for HogQL queries. */
  POSTHOG_PROJECT_ID?: string;
  /** PostHog app/query host (e.g. https://eu.posthog.com). */
  POSTHOG_QUERY_HOST?: string;
}
