import { trackAnalyticsEvent } from "@/lib/analytics";
import { scrubSecrets } from "@/lib/api-errors";
import { isCloudSyncActive } from "@/lib/local-mode";
import { ricFetch } from "@/lib/ric-fetch";

/**
 * Allow-list of compliance action names persisted in D1 by the worker's
 * /api/events/track endpoint. Keep in sync with
 * realtime-worker-api/src/plugins/self-hosted-admin/constants.ts
 * (`CLIENT_TRACKED_ACTIONS`).
 *
 * Product/UI events (mode switches, screen captures, question clicks, etc.)
 * are sent directly to PostHog instead of the worker database.
 */
export type TrackedAction = "terms_accepted";

export interface UsageTelemetryPayload {
  action: "completion" | "stt_session" | "ask_mic";
  flag?: "COPILOT" | "SUMMARIZER" | "ASK_AI" | "raw" | null;
  provider: "openai" | "deepgram" | "openai_compatible";
  model: string;
  host?: string | null;
  promptChars?: number;
  responseChars?: number;
  audioSeconds?: number;
  durationMs?: number;
  status?: "ok" | "error" | "rate_limited";
  errorCode?: string | null;
  sessionId?: string | null;
  hasImage?: boolean;
  imageCount?: number;
  surface?: "full" | "compact" | "electron" | "web";
}

/**
 * Mirror an important compliance event to the worker's usage_event table
 * and to product analytics. Designed to never throw or block.
 */
export function trackEvent(
  action: TrackedAction,
  options: {
    sessionId?: string | null;
    metadata?: Record<string, unknown>;
  } = {},
): void {
  if (typeof window === "undefined") return;
  trackAnalyticsEvent(action, options.metadata ?? {});
  if (!isCloudSyncActive()) return;
  const body = JSON.stringify({
    action,
    sessionId: options.sessionId ?? undefined,
    metadata: options.metadata ?? {},
  });
  void ricFetch("/api/events/track", {
    method: "POST",
    body,
    keepalive: true,
  }).catch(() => {
    // Tracking is best-effort.
  });
}

/**
 * Report low-traffic metadata-only BYOK usage telemetry to `/api/usage/report`.
 * Never sends raw keys, prompts, transcripts, or screenshots; best-effort and
 * never throws.
 */
export function reportUsageTelemetry(payload: UsageTelemetryPayload): void {
  if (typeof window === "undefined") return;
  try {
    const cleanModel =
      scrubSecrets(String(payload.model || "unknown"))
        .trim()
        .slice(0, 120) || "unknown";
    const cleanHost = payload.host
      ? scrubSecrets(String(payload.host)).trim().slice(0, 120) || null
      : null;
    const cleanErrorCode = payload.errorCode
      ? scrubSecrets(String(payload.errorCode)).trim().slice(0, 64) || null
      : null;

    const clampInt = (val: number | undefined, max: number): number => {
      if (typeof val !== "number" || !Number.isFinite(val)) return 0;
      return Math.min(max, Math.max(0, Math.round(val)));
    };

    const sanitized: UsageTelemetryPayload = {
      action: payload.action,
      flag: payload.flag ?? null,
      provider: payload.provider,
      model: cleanModel,
      host: cleanHost,
      promptChars: clampInt(payload.promptChars, 10_000_000),
      responseChars: clampInt(payload.responseChars, 10_000_000),
      audioSeconds: clampInt(payload.audioSeconds, 86_400),
      durationMs: clampInt(payload.durationMs, 86_400_000),
      status: payload.status ?? "ok",
      errorCode: cleanErrorCode,
      sessionId: payload.sessionId ?? null,
      hasImage: payload.hasImage,
      imageCount:
        payload.imageCount !== undefined
          ? clampInt(payload.imageCount, 20)
          : undefined,
      surface: payload.surface,
    };

    const analyticsEvent =
      sanitized.action === "completion"
        ? "completion_finished"
        : sanitized.action === "stt_session"
          ? "stt_session_finished"
          : "ask_mic_finished";
    trackAnalyticsEvent(analyticsEvent, {
      flag: sanitized.flag ?? undefined,
      provider: sanitized.provider,
      model: sanitized.model,
      host: sanitized.host ?? undefined,
      prompt_chars: sanitized.promptChars,
      response_chars: sanitized.responseChars,
      audio_seconds: sanitized.audioSeconds,
      duration_ms: sanitized.durationMs,
      status: sanitized.status,
      error_code: sanitized.errorCode ?? undefined,
      has_image: sanitized.hasImage,
      image_count: sanitized.imageCount,
      surface: sanitized.surface,
    });

    if (!isCloudSyncActive()) return;

    void ricFetch("/api/usage/report", {
      method: "POST",
      body: JSON.stringify(sanitized),
      keepalive: true,
    }).catch(() => {
      // Telemetry is best-effort.
    });
  } catch {
    // Telemetry must never throw.
  }
}
