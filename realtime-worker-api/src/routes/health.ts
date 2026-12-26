/** GET /api/health — lightweight liveness for status pages. */

import type { Env } from "../env";
import { jsonResponse } from "../lib/http";

export async function handleHealth(
  _request: Request,
  env: Env,
): Promise<Response> {
  const started = Date.now();
  let dbOk = false;
  try {
    await env.DB.prepare("SELECT 1").first();
    dbOk = true;
  } catch {
    dbOk = false;
  }

  return jsonResponse(
    {
      status: dbOk ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      latencyMs: Date.now() - started,
      mode: "byok_local",
      checks: {
        database: { ok: dbOk },
      },
    },
    dbOk ? 200 : 503,
  );
}
