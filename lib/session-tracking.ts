import { trackAnalyticsEvent } from "@/lib/analytics";
import { scrubSecrets } from "@/lib/api-errors";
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

export interface LiveSessionStartOpts {
  surface?: "web" | "electron";
  metadata?: Record<string, unknown>;
}

export interface LiveSessionStartResult {
  sessionId: string;
  startedAt: string;
}

/** Register a new live interview session. Returns null on auth/network failure.
 *
 *  On the "you already have N active sessions" 409 (the user's previous
 *  Electron process was force-killed before its end ping fired), we
 *  automatically call `/api/sessions/end-all` and retry ONCE so the user
 *  never sees a stuck-recorder UX from a crash. We retry exactly once to
 *  avoid an unbounded loop if the worker is genuinely refusing for
 *  another reason.
 */
export async function startLiveSession(
  opts: LiveSessionStartOpts = {},
): Promise<LiveSessionStartResult | null> {
  const post = (): Promise<Response> =>
    ricFetch("/api/sessions/start", {
      method: "POST",
      body: JSON.stringify(opts),
    });

  try {
    let res = await post();
    if (res.status === 409) {
      // Stale-session cap hit — bulk-clear and retry once.
      const cleared = await endAllLiveSessions("auto_recover_from_409");
      if (cleared !== null) res = await post();
    }
    if (!res.ok) return null;
    return (await res.json()) as LiveSessionStartResult;
  } catch {
    return null;
  }
}

/**
 * Mark the live session ended. Best-effort; failures are swallowed.
 *
 * `keepalive: true` so the request survives page unload — important
 * because we call this from the recorder's unmount path.
 */
export async function endLiveSession(
  sessionId: string,
  reason: string = "user_stopped",
): Promise<void> {
  try {
    await ricFetch("/api/sessions/end", {
      method: "POST",
      body: JSON.stringify({ sessionId, reason }),
      keepalive: true,
    });
  } catch {
    // Best-effort tracking call.
  }
}

/**
 * Send a lightweight heartbeat for an active live session so long-running
 * interviews without UI button clicks are never reaped as stale.
 */
export async function heartbeatLiveSession(sessionId: string): Promise<void> {
  try {
    await ricFetch("/api/sessions/heartbeat", {
      method: "POST",
      body: JSON.stringify({ sessionId }),
    });
  } catch {
    // Best-effort heartbeat.
  }
}

/**
 * End every active live_session row owned by the signed-in user.
 *
 * Used in two places:
 *   1. App startup, to clear zombie rows left by a force-killed Electron
 *      process whose unload hook never got to call `endLiveSession`.
 *   2. Recovery path when `startLiveSession` 409s with "you already have
 *      N active sessions" — call this and retry start once.
 *
 * Returns the number of rows ended (or null on transport failure).
 * Idempotent server-side: zero rows is a normal "all clean" response.
 */
async function endAllLiveSessions(
  reason: string = "client_cleanup",
): Promise<number | null> {
  try {
    const res = await ricFetch("/api/sessions/end-all", {
      method: "POST",
      body: JSON.stringify({ reason }),
      keepalive: true,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { endedCount?: number };
    return typeof body.endedCount === "number" ? body.endedCount : 0;
  } catch {
    return null;
  }
}

/**
 * Mirror an important user-side event to the worker's important-events
 * table so admins can query it. Independent of PostHog; both systems
 * receive the same event but have different consumers (PostHog for
 * product analytics, our backend for the admin dashboard).
 *
 * Designed to never throw and never block the calling code.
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

    const sanitized: UsageTelemetryPayload = {
      action: payload.action,
      flag: payload.flag ?? null,
      provider: payload.provider,
      model: cleanModel,
      host: cleanHost,
      promptChars: Math.max(0, Math.round(payload.promptChars ?? 0)),
      responseChars: Math.max(0, Math.round(payload.responseChars ?? 0)),
      audioSeconds: Math.max(0, Math.round(payload.audioSeconds ?? 0)),
      durationMs: Math.max(0, Math.round(payload.durationMs ?? 0)),
      status: payload.status ?? "ok",
      errorCode: cleanErrorCode,
      sessionId: payload.sessionId ?? null,
      hasImage: payload.hasImage,
      imageCount:
        payload.imageCount !== undefined
          ? Math.max(0, Math.round(payload.imageCount))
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
