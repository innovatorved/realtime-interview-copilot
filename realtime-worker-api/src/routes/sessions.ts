/** /api/sessions/* — retired live-session tracking endpoints.
 *
 *  Active session telemetry moved to PostHog (`recording_started` /
 *  `recording_stopped`). These endpoints remain as zero-D1, zero-auth no-ops
 *  so older installed desktop versions never receive 404/500 errors. */

import { jsonResponse } from "../lib/http";
import type { Env } from "../env";

export async function handleSessionStart(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  return jsonResponse(
    { sessionId: "disabled", startedAt: new Date().toISOString() },
    200,
  );
}

export async function handleSessionEnd(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  return jsonResponse({ ok: true, endedAt: new Date().toISOString() });
}

export async function handleSessionEndAll(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  return jsonResponse({ ok: true, endedCount: 0 });
}

export async function handleSessionHeartbeat(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  return jsonResponse({ ok: true });
}
