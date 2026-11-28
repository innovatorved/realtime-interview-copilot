/** Module-level constants and allow-lists for the admin plugin. */

import adminCfg from "../../config.json";

export const DISPOSABLE_DOMAINS = new Set(adminCfg.sentinel.disposableDomains);
export const RATE_LIMIT_WINDOW_MS = adminCfg.sentinel.rateLimits.windowMs;

export const MAX_QUERY_LEN = 120;
export const MAX_LIMIT = 100;
export const DEFAULT_LIMIT = 50;

export const USAGE_WINDOW_MS: Record<string, number> = {
  "1h": 3_600_000,
  "24h": 86_400_000,
  "7d": 7 * 86_400_000,
  "30d": 30 * 86_400_000,
  "90d": 90 * 86_400_000,
};

/**
 * Canonical client-side tracked actions accepted by `/api/events/track`.
 */
export const CLIENT_TRACKED_ACTIONS = [
  "recording_start",
  "recording_stop",
  "screen_capture",
  "question_asked",
  "mode_switched",
  "completion_saved",
  "session_resumed",
  "session_paused_by_user",
  "terms_accepted",
] as const;

/**
 * Combines client-tracked actions (`CLIENT_TRACKED_ACTIONS`) with the
 * server-side actions recorded automatically. Anything not on this list is
 * rejected by admin filter queries.
 */
export const IMPORTANT_EVENT_ACTIONS = [
  ...CLIENT_TRACKED_ACTIONS,
  "session_started",
  "session_ended",
  "completion",
  "stt_session",
  "ask_mic",
  "deepgram_key",
  "note_create",
  "note_delete",
  "export_markdown",
  "export_pdf",
] as const;

export const ANNOUNCEMENT_KIND = ["banner", "popup", "toast"] as const;
export const ANNOUNCEMENT_SEVERITY = [
  "info",
  "success",
  "warning",
  "error",
  "announcement",
] as const;
export const ANNOUNCEMENT_STATUS = ["active", "paused", "archived"] as const;
export const ANNOUNCEMENT_AUDIENCE = ["all", "users"] as const;
export const ANNOUNCEMENT_PLATFORM = ["all", "macos", "windows"] as const;
