/** CSRF defence: cookies are SameSite=None so a malicious site COULD issue
 *  a cross-origin POST to our worker with the user's session cookie. We
 *  block any state-changing request whose Origin is not in our trusted
 *  list. Same-origin requests from the Electron build send `null`
 *  (file://) — we let those through.
 *
 *  Defense-in-depth: mutating /api/* (except /api/auth/*) must also send
 *  X-Requested-With: RIC-Desktop from our desktop client. */

import { getTrustedOrigins, type TrustedOriginEnv } from "../auth";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const RIC_CLIENT_HEADER = "RIC-Desktop";

export type CsrfFailureReason = "forbidden_origin" | "missing_client_header";

export function csrfCheck(
  request: Request,
  env?: TrustedOriginEnv,
): CsrfFailureReason | null {
  if (!STATE_CHANGING_METHODS.has(request.method)) return null;

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const isAuthPath = path === "/api/auth" || path.startsWith("/api/auth/");
  const isAdminPath = path.startsWith("/api/auth/self-hosted-admin/");

  const origin = request.headers.get("Origin");
  if (isAdminPath && origin === "null") {
    return "forbidden_origin";
  }
  const trustedOrigins = getTrustedOrigins(env);
  if (origin !== null && origin !== "null" && !trustedOrigins.has(origin)) {
    return "forbidden_origin";
  }

  const requiresClientHeader =
    (path.startsWith("/api/") && !isAuthPath) ||
    path === "/completion" ||
    path === "/deepgram" ||
    path === "/deepgram/ask";
  if (requiresClientHeader) {
    const clientHeader = request.headers.get("X-Requested-With");
    if (clientHeader !== RIC_CLIENT_HEADER) {
      return "missing_client_header";
    }
  }

  return null;
}
