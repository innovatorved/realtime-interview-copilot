/** Canonical Content-Security-Policy strings (imported by TS/JS consumers). */

export const DEV_CSP =
  "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; frame-src 'self' blob:; form-action 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline' blob: https://*.i.posthog.com; connect-src 'self' http://localhost:8787 https://*.i.posthog.com https://sso.vedgupta.in https://copilot.vedgupta.in https://admin.copilot.vedgupta.in https://realtime-worker-api-prod.vedgupta.in https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.i.posthog.com https://*.googleusercontent.com https://avatars.githubusercontent.com; font-src 'self' data:; media-src 'self' blob:;";

/** Packaged Electron CSP: all BYOK HTTP + STT WebSocket traffic runs in the
 *  main process, so renderer `connect-src` requires no `https:` / `wss:` wildcards. */
export const PROD_ELECTRON_CSP =
  "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; frame-src 'self' blob:; form-action 'self'; script-src 'self' 'unsafe-inline' blob: https://*.i.posthog.com; connect-src 'self' https://*.i.posthog.com https://sso.vedgupta.in https://copilot.vedgupta.in https://admin.copilot.vedgupta.in https://realtime-worker-api-prod.vedgupta.in; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.i.posthog.com https://*.googleusercontent.com https://avatars.githubusercontent.com; font-src 'self' data:; media-src 'self' blob:;";

/** Static web-export CSP (browser BYOK connects directly to arbitrary provider hosts). */
export const PROD_CSP =
  "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; frame-src 'self' blob:; form-action 'self'; script-src 'self' 'unsafe-inline' blob: https://*.i.posthog.com; connect-src 'self' https://*.i.posthog.com https://sso.vedgupta.in https://copilot.vedgupta.in https://admin.copilot.vedgupta.in https://realtime-worker-api-prod.vedgupta.in https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.i.posthog.com https://*.googleusercontent.com https://avatars.githubusercontent.com; font-src 'self' data:; media-src 'self' blob:;";

/** Same as PROD_CSP without `frame-ancestors`, which CSP3 forbids in `<meta>` tags. */
export const PROD_META_CSP = PROD_CSP.replace(" frame-ancestors 'none';", "");
