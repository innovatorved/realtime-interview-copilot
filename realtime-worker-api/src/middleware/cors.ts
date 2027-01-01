/** CORS layer shared with Better Auth's trusted-origin allowlist. */

import {
  TRUSTED_ORIGINS as AUTH_TRUSTED_ORIGINS,
  getTrustedOrigins,
  type TrustedOriginEnv,
} from "../auth";

const ALLOWED_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const ALLOWED_HEADERS = "Content-Type,Authorization,X-Requested-With";
const CORS_MAX_AGE = "86400";

/** Single source of truth for always-allowed origins, re-exported to callers
 *  that need the static production/desktop set. Dynamic per-request origin
 *  checks use `getTrustedOrigins(env)` so CORS and Better Auth never drift. */
export const TRUSTED_ORIGINS: ReadonlySet<string> = new Set<string>(
  AUTH_TRUSTED_ORIGINS,
);

const DEFAULT_ALLOW_ORIGIN = "https://copilot.vedgupta.in";

function buildCorsHeaders(request: Request, env?: TrustedOriginEnv) {
  const origin = request.headers.get("Origin");
  const trustedOrigins = getTrustedOrigins(env);
  const allowOrigin =
    origin && origin !== "null" && trustedOrigins.has(origin)
      ? origin
      : DEFAULT_ALLOW_ORIGIN;

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": ALLOWED_METHODS,
    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": CORS_MAX_AGE,
    Vary: "Origin",
  } satisfies Record<string, string>;
}

export function withCors(
  response: Response,
  request: Request,
  env?: TrustedOriginEnv,
): Response {
  const corsHeaders = buildCorsHeaders(request, env);
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders)) {
    headers.set(key, value);
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function handleOptions(
  request: Request,
  env?: TrustedOriginEnv,
): Response {
  const headers = buildCorsHeaders(request, env);
  return new Response(null, {
    status: 200,
    headers,
  });
}
