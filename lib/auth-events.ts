/**
 * Session-expiry & mid-session access-change signaling between the network
 * layer and the auth UI.
 *
 * - 401 from non-auth API calls triggers `auth:session-expired`.
 * - 403 (`BANNED_USER` / `PENDING_APPROVAL`) triggers `auth:access-changed` so
 *   AuthGuard re-checks `/api/auth/get-session` and locks the UI immediately.
 */

const SESSION_EXPIRED_EVENT = "auth:session-expired";
const ACCESS_CHANGED_EVENT = "auth:access-changed";
const LOGOUT_EVENT = "auth:logout";
const LOCAL_MODE_CHANGED_EVENT = "auth:local-mode-changed";
const SIGN_IN_VISIBILITY_EVENT = "auth:sign-in-visibility";
const DEBOUNCE_MS = 5000;
const ACCESS_DEBOUNCE_MS = 2000;

let lastNotified = 0;
let lastAccessNotified = 0;

export function notifyLocalModeChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LOCAL_MODE_CHANGED_EVENT));
}

export function onLocalModeChanged(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(LOCAL_MODE_CHANGED_EVENT, handler);
  return () => window.removeEventListener(LOCAL_MODE_CHANGED_EVENT, handler);
}

export function requestSignIn(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(SIGN_IN_VISIBILITY_EVENT, { detail: true }),
  );
}

export function dismissSignIn(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(SIGN_IN_VISIBILITY_EVENT, { detail: false }),
  );
}

export function onSignInVisibilityChanged(
  handler: (open: boolean) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (e: Event) => {
    handler(Boolean((e as CustomEvent<boolean>).detail));
  };
  window.addEventListener(SIGN_IN_VISIBILITY_EVENT, listener);
  return () => window.removeEventListener(SIGN_IN_VISIBILITY_EVENT, listener);
}

export function notifyLogout(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LOGOUT_EVENT));
}

export function onLogout(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(LOGOUT_EVENT, handler);
  return () => window.removeEventListener(LOGOUT_EVENT, handler);
}

export function notifySessionExpired(): void {
  if (typeof window === "undefined") return;
  const now = Date.now();
  if (now - lastNotified < DEBOUNCE_MS) return;
  lastNotified = now;
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
}

export function onSessionExpired(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(SESSION_EXPIRED_EVENT, handler);
  return () => window.removeEventListener(SESSION_EXPIRED_EVENT, handler);
}

export function notifyAccessChanged(): void {
  if (typeof window === "undefined") return;
  const now = Date.now();
  if (now - lastAccessNotified < ACCESS_DEBOUNCE_MS) return;
  lastAccessNotified = now;
  window.dispatchEvent(new Event(ACCESS_CHANGED_EVENT));
}

export function onAccessChanged(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(ACCESS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(ACCESS_CHANGED_EVENT, handler);
}
