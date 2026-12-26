/** /api/completion — retired server-managed LLM endpoint.
 *
 *  Server-paid AI keys have been retired in favor of client-side BYOK.
 *  Returns HTTP 410 Gone with code BYOK_REQUIRED so older clients surface
 *  a clear upgrade/settings prompt without invoking any upstream provider. */

import type { Env } from "../env";
import { jsonResponse } from "../lib/http";

const BYOK_RETIRED_BODY = {
  error:
    "Server-managed AI keys are retired. Please update Meeting Copilot and enter your own OpenAI, OpenAI-compatible, or Deepgram API keys in Settings.",
  code: "BYOK_REQUIRED",
  updateRequired: true,
} as const;

export async function handleCompletion(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<Response> {
  return jsonResponse(BYOK_RETIRED_BODY, 410);
}
