/**
 * Translate fetch / SSE failures into short, user-readable messages and
 * scrub any sensitive credentials before errors hit UI, PostHog, or telemetry.
 */

import { scrubSecrets } from "@/lib/byok-shared";

export { scrubSecrets };

const DEFAULT_MESSAGE = "Something went wrong. Please try again.";

/**
 * Map an arbitrary thrown error to a short, secret-free error code suitable
 * for low-traffic usage telemetry (<= 64 chars).
 */
export function classifyErrorCode(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "AbortError") return "aborted";
    const msg = err.message || "";
    const statusMatch = msg.match(/\bHTTP\s*(\d{3})\b|status:\s*(\d{3})/i);
    if (statusMatch) {
      const code = Number.parseInt(statusMatch[1] ?? statusMatch[2], 10);
      if (Number.isFinite(code)) {
        if (code === 429) return "rate_limited";
        if (code === 408 || code === 504) return "timeout";
        if (code === 413) return "payload_too_large";
        if (code === 400 || code === 422) return "bad_request";
        if (code >= 500 && code < 600) return "http_5xx";
        return `http_${code}`;
      }
    }
    if (/not configured|API key|Configure your/i.test(msg)) {
      return "missing_key";
    }
    if (
      /Failed to fetch|NetworkError|net::|ECONNREFUSED|ENOTFOUND/i.test(msg)
    ) {
      return "network_error";
    }
    if (/SSE buffer overflow/i.test(msg)) {
      return "buffer_overflow";
    }
    if (/WebSocket|websocket/i.test(msg)) {
      return "websocket_error";
    }
    if (
      /NotAllowedError|SecurityError|permission/i.test(`${err.name} ${msg}`)
    ) {
      return "permission_denied";
    }
    if (/NotFoundError|device not found/i.test(`${err.name} ${msg}`)) {
      return "device_not_found";
    }
  }
  return "unknown_error";
}

export type ErrorScope = "app" | "byok";

/**
 * Returns true when an error message indicates an API key, endpoint, Base URL,
 * or model configuration problem that the user can fix in Settings.
 */
export function isSettingsRelatedError(message: string): boolean {
  if (!message) return false;
  return /API key|Base URL|model|endpoint|Settings|HTTP\s*(401|403|404)|Configure your|rejected your (?:key|request)|Deepgram key/i.test(
    message,
  );
}

/**
 * Map an HTTP `Response` (or just a status code) to a friendly message.
 *
 * Pass `kind: "no-input"` when the failure was preceded by an empty
 * transcription / question — we substitute a clearer "no data to work on"
 * message in that case so the user knows the fix is to add input rather
 * than retry the request as-is.
 *
 * Pass `scope: "byok"` for direct user-configured AI provider calls so HTTP
 * 401, 403, and 404 map to API key / Base URL / Model guidance instead of
 * app-session sign-out messages.
 */
export function humanizeHttpStatus(
  status: number,
  opts: {
    kind?: "no-input" | "generic";
    scope?: ErrorScope;
    isListening?: boolean;
  } = {},
): string {
  const { kind = "generic", scope = "app", isListening = false } = opts;
  if (kind === "no-input") {
    return isListening
      ? "Listening, but no speech captured yet. Check your audio source or wait for speech."
      : "No transcript yet. Start listening to capture audio.";
  }
  if (status === 400 || status === 422) {
    return "Nothing to send — start transcription or type a question first.";
  }
  if (status === 401) {
    return scope === "byok"
      ? "AI provider rejected your API key (HTTP 401). Check your API key in Settings."
      : "You're signed out. Please sign in again.";
  }
  if (status === 403) {
    return scope === "byok"
      ? "AI provider denied access (HTTP 403). Check your API key and model permissions in Settings."
      : "You don't have access. Please sign in again.";
  }
  if (status === 404) {
    return scope === "byok"
      ? "AI endpoint or model not found (HTTP 404). Check your Base URL and Model in Settings."
      : "AI service not available right now. Please try again.";
  }
  if (status === 408 || status === 504) {
    return "The AI took too long to respond. Please try again.";
  }
  if (status === 429) {
    return "Too many requests — please wait a moment and try again.";
  }
  if (status >= 500) {
    return "AI service hiccup — please try again in a moment.";
  }
  return DEFAULT_MESSAGE;
}

/**
 * Translate any thrown value (including `Error`, `Response`, or random
 * objects) into a friendly, secret-scrubbed message.
 */
export function humanizeError(
  err: unknown,
  opts: { scope?: ErrorScope } = {},
): string {
  const { scope = "app" } = opts;
  if (err instanceof Error) {
    if (err.name === "AbortError") return "";
    const msg = scrubSecrets(err.message);
    const match = msg.match(/(?:status:\s*|^HTTP\s+)(\d{3})/i);
    if (match) {
      const status = Number.parseInt(match[1], 10);
      if (Number.isFinite(status)) return humanizeHttpStatus(status, { scope });
    }
    if (/^Failed to fetch$|NetworkError|net::/i.test(msg)) {
      return "Network error — check your connection and try again.";
    }
    if (/Response body is null/i.test(msg)) {
      return "AI service returned an empty response. Please try again.";
    }
    if (/SSE buffer overflow/i.test(msg)) {
      return "Response was too large to read. Please try a shorter prompt.";
    }
    if (msg) {
      return msg.length <= 300 ? msg : `${msg.slice(0, 297)}…`;
    }
  }
  return DEFAULT_MESSAGE;
}
