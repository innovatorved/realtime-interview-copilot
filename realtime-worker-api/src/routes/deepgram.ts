/** /api/deepgram and /api/deepgram/ask — retired server-managed STT key endpoints.
 *
 *  Server-paid Deepgram key minting has been retired in favor of client-side
 *  BYOK. Both routes return HTTP 410 Gone with code BYOK_REQUIRED and never
 *  call Deepgram with admin secrets. */

import { jsonResponse } from "../lib/http";
import type { Env } from "../env";

const BYOK_RETIRED_BODY = {
  error:
    "Server-managed AI keys are retired. Please update Meeting Copilot and enter your own OpenAI, OpenAI-compatible, or Deepgram API keys in Settings.",
  code: "BYOK_REQUIRED",
  updateRequired: true,
} as const;

export async function handleDeepgram(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  return jsonResponse(BYOK_RETIRED_BODY, 410);
}

export async function handleDeepgramAsk(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  return jsonResponse(BYOK_RETIRED_BODY, 410);
}
