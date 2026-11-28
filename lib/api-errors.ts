/**
 * Translate fetch / SSE failures into short, user-readable messages and
 * scrub any sensitive credentials before errors hit UI, PostHog, or telemetry.
 */

const DEFAULT_MESSAGE = "Something went wrong. Please try again.";

/**
 * Strip API keys, Bearer/Token headers, and OpenAI Realtime WS key subprotocols
 * from error messages before surfacing them to the UI or analytics.
 */
export function scrubSecrets(msg: string): string {
  if (!msg) return "";
  return msg
    .replace(/openai-insecure-api-key[^\s"',)}\]]*/gi, "[redacted-ws-key]")
    .replace(/Bearer\s+\S+/gi, "[redacted-bearer]")
    .replace(/Token\s+\S+/gi, "[redacted-token]")
    .replace(/sk-[A-Za-z0-9._-]{8,}/g, "[redacted-key]")
    .replace(/gsk_[A-Za-z0-9._-]{8,}/g, "[redacted-key]");
}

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
    if (/Failed to fetch|NetworkError|net::|ECONNREFUSED|ENOTFOUND/i.test(msg)) {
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

function humanizeQuotaExceeded(resetAt?: string | null): string {
  if (resetAt) {
    try {
      const date = new Date(resetAt);
      if (!Number.isNaN(date.getTime())) {
        return `You've reached your usage limit. Your quota resets on ${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}.`;
      }
    } catch {
      /* fall through */
    }
  }
  return "You've reached your usage limit for this billing cycle. Please try again later.";
}

function isQuotaExceededPayload(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const obj = data as Record<string, unknown>;
  if (obj.code === "quota_exceeded" || obj.error === "quota_exceeded") {
    return true;
  }
  if (
    typeof obj.error === "string" &&
    /quota[_\s-]?exceeded/i.test(obj.error)
  ) {
    return true;
  }
  return false;
}

/** Parse a failed API JSON body and return a friendly message when possible. */
export async function parseApiErrorResponse(res: Response): Promise<string> {
  try {
    const data = (await res.clone().json()) as Record<string, unknown>;
    if (isQuotaExceededPayload(data)) {
      const resetAt =
        typeof data.resetAt === "string"
          ? data.resetAt
          : typeof data.cycleResetAt === "string"
            ? data.cycleResetAt
            : null;
      return humanizeQuotaExceeded(resetAt);
    }
    if (typeof data.error === "string" && data.error.trim()) {
      if (/quota[_\s-]?exceeded/i.test(data.error)) {
        return humanizeQuotaExceeded(
          typeof data.resetAt === "string" ? data.resetAt : null,
        );
      }
      return scrubSecrets(data.error);
    }
  } catch {
    /* not JSON */
  }
  return humanizeHttpStatus(res.status);
}

/**
 * Map an HTTP `Response` (or just a status code) to a friendly message.
 *
 * Pass `kind: "no-input"` when the failure was preceded by an empty
 * transcription / question — we substitute a clearer "no data to work on"
 * message in that case so the user knows the fix is to add input rather
 * than retry the request as-is.
 */
export function humanizeHttpStatus(
  status: number,
  opts: { kind?: "no-input" | "generic" | "ask-ai" | "quota_exceeded" } = {},
): string {
  const { kind = "generic" } = opts;
  if (kind === "quota_exceeded" || status === 402) {
    return humanizeQuotaExceeded();
  }
  if (kind === "ask-ai") {
    if (status === 0) {
      return "Type a question or attach a screenshot to get started.";
    }
    if (status === 400 || status === 422) {
      return "Couldn't send that — type a question or attach a screenshot.";
    }
    if (status === 413) {
      return "Question or screenshots too large. Remove an image or shorten the prompt.";
    }
  }
  if (kind === "no-input") {
    return "No data to work on yet — start transcription or type a question first.";
  }
  if (status === 400 || status === 422) {
    return "Nothing to send — start transcription or type a question first.";
  }
  if (status === 401) {
    return "You're signed out. Please sign in again.";
  }
  if (status === 403) {
    return "You don't have access. Please sign in again.";
  }
  if (status === 404) {
    return "AI service not available right now. Please try again.";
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
export function humanizeError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "AbortError") return "";
    const msg = scrubSecrets(err.message);
    if (/quota[_\s-]?exceeded/i.test(msg)) {
      return humanizeQuotaExceeded();
    }
    const match = msg.match(/(?:status:\s*|^HTTP\s+)(\d{3})/i);
    if (match) {
      const status = Number.parseInt(match[1], 10);
      if (Number.isFinite(status)) return humanizeHttpStatus(status);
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
    if (msg && msg.length < 160) return msg;
  }
  return DEFAULT_MESSAGE;
}
