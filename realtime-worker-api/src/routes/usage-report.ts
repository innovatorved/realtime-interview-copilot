/** /api/usage/report — client-side BYOK usage telemetry & quota reporting.
 *
 *  Records anonymized usage metrics (provider, model, host, char counts,
 *  audio duration, latency, error code) without ever persisting prompt bodies
 *  or API keys. Rejects payloads containing secret key patterns. */

import { z } from "zod";
import { getDb } from "../db";
import { jsonResponse } from "../lib/http";
import { SAFE_SESSION_ID_RE } from "../lib/ids";
import {
  authErrorResponse,
  getAuthenticatedUser,
  isAuthed,
} from "../middleware/auth";
import { consumeQuota } from "../services/quota.service";
import { recordUsage } from "../usage";
import type { Env } from "../env";

const SECRET_PATTERN_RE =
  /sk-[A-Za-z0-9_-]{10,}|gsk_[A-Za-z0-9_-]{10,}|Bearer\s+|Token\s+|openai-insecure-api-key/i;

export const usageReportSchema = z.object({
  action: z.enum(["completion", "stt_session", "ask_mic"]),
  flag: z.enum(["COPILOT", "SUMMARIZER", "ASK_AI", "raw"]).optional().nullable(),
  provider: z.enum(["openai", "deepgram", "openai_compatible"]),
  model: z.string().min(1).max(120),
  host: z.string().max(120).optional().nullable(),
  promptChars: z.number().int().min(0).max(10_000_000).optional().default(0),
  responseChars: z.number().int().min(0).max(10_000_000).optional().default(0),
  audioSeconds: z.number().int().min(0).max(86_400).optional().default(0),
  durationMs: z.number().int().min(0).max(86_400_000).optional().default(0),
  status: z.enum(["ok", "error", "rate_limited"]).default("ok"),
  errorCode: z.string().max(64).optional().nullable(),
  sessionId: z.string().regex(SAFE_SESSION_ID_RE).optional().nullable(),
  hasImage: z.boolean().optional(),
  imageCount: z.number().int().min(0).max(20).optional(),
  surface: z.enum(["full", "compact", "electron", "web"]).optional(),
});

export type UsageReportPayload = z.infer<typeof usageReportSchema>;

export function containsSecretPattern(
  data: Pick<UsageReportPayload, "model" | "host" | "errorCode">,
): boolean {
  return (
    SECRET_PATTERN_RE.test(data.model) ||
    (typeof data.host === "string" && SECRET_PATTERN_RE.test(data.host)) ||
    (typeof data.errorCode === "string" &&
      SECRET_PATTERN_RE.test(data.errorCode))
  );
}

export async function handleUsageReport(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const authResult = await getAuthenticatedUser(request, env, ctx);
  if (!isAuthed(authResult)) return authErrorResponse(authResult.error);

  if (env.COMPLETION_LIMITER) {
    try {
      const { success } = await env.COMPLETION_LIMITER.limit({
        key: `usage_report:${authResult.id}`,
      });
      if (!success) {
        return jsonResponse({ error: "Usage report rate limit exceeded" }, 429);
      }
    } catch (err) {
      console.warn("[Worker] usage_report limiter threw, failing closed:", err);
      return jsonResponse({ error: "Rate limiter unavailable" }, 503);
    }
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const parsed = usageReportSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "Invalid usage report payload",
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      400,
    );
  }

  const data = parsed.data;
  if (containsSecretPattern(data)) {
    return jsonResponse(
      { error: "Secret-like tokens are not permitted in usage reports" },
      400,
    );
  }

  const metadata: Record<string, unknown> = {
    keyMode: "byok_local",
    provider: data.provider,
    host: data.host ?? null,
    audioSeconds: data.audioSeconds,
    hasImage: data.hasImage,
    imageCount: data.imageCount,
    surface: data.surface,
    ...(data.sessionId ? { sessionId: data.sessionId } : {}),
  };

  recordUsage(env, ctx, request, authResult, data.action, {
    flag: data.flag ?? null,
    model: data.model,
    promptChars: data.promptChars,
    responseChars: data.responseChars,
    durationMsOverride: data.durationMs,
    status: data.status,
    errorCode: data.errorCode ?? null,
    metadata,
  });

  if (data.sessionId) {
    const sessionId = data.sessionId;
    ctx.waitUntil(
      (async () => {
        try {
          await env.DB.prepare(
            `UPDATE live_session SET eventCount = eventCount + 1, lastSeenAt = ?1
               WHERE id = ?2 AND userId = ?3 AND endedAt IS NULL`,
          )
            .bind(Math.floor(Date.now() / 1000), sessionId, authResult.id)
            .run();
        } catch (e) {
          console.warn("[Worker] usage-report session event bump failed:", e);
        }
      })(),
    );
  }

  if (data.status === "ok") {
    if (data.action === "completion") {
      ctx.waitUntil(
        consumeQuota(getDb(env), env, authResult.id, "completion", {
          completions: 1,
        }).catch((e) =>
          console.warn("[Worker] usage-report quota consume failed:", e),
        ),
      );
    } else if (
      (data.action === "stt_session" || data.action === "ask_mic") &&
      data.audioSeconds > 0
    ) {
      ctx.waitUntil(
        consumeQuota(getDb(env), env, authResult.id, "deepgram_seconds", {
          seconds: data.audioSeconds,
        }).catch((e) =>
          console.warn("[Worker] usage-report quota consume failed:", e),
        ),
      );
    }
  }

  return jsonResponse({ ok: true });
}
