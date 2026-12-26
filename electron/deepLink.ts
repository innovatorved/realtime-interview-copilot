import { app, BrowserWindow } from "electron";

type WindowAccessor = () => BrowserWindow | null;

const DEEP_LINK_SCHEME = "realtime-copilot";

let pendingDeepLinkUrl: string | null = null;

function dispatchDeepLinkToWindow(
  parsed: URL,
  w: BrowserWindow,
): void {
  if (w.isMinimized()) w.restore();
  if (!w.isVisible()) w.show();
  w.focus();
  if (parsed.hostname.toLowerCase() === "auth-callback") {
    const ticket = parsed.searchParams.get("ticket");
    const state = parsed.searchParams.get("state");
    const error = parsed.searchParams.get("error");
    w.webContents.send("auth:deep-link-callback", {
      ticket:
        ticket && /^[A-Za-z0-9_-]{16,128}$/.test(ticket) ? ticket : null,
      state:
        state && /^[A-Za-z0-9_-]{16,128}$/.test(state) ? state : null,
      error:
        error && /^[A-Za-z0-9_-]{1,64}$/.test(error) ? error : null,
    });
  }
}

/** Validate + route an incoming deep link. We only enable the protocol
 *  client when we can actually validate and route incoming URLs —
 *  otherwise a malicious site could launch us with arbitrary payloads.
 *
 *  Whitelists a small set of action paths; query/hash are dropped so
 *  unvalidated data cannot reach the renderer. */
function handleDeepLink(rawUrl: string | undefined, getWindow: WindowAccessor) {
  if (!rawUrl) return;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    console.warn("Ignoring malformed deep link");
    return;
  }
  if (parsed.protocol !== `${DEEP_LINK_SCHEME}:`) {
    console.warn("Ignoring deep link with unexpected scheme:", parsed.protocol);
    return;
  }
  const allowedHosts = new Set(["open", "auth-callback"]);
  const host = parsed.hostname.toLowerCase();
  if (!allowedHosts.has(host)) {
    console.warn("Ignoring deep link with unknown action:", host);
    return;
  }
  const w = getWindow();
  if (w && !w.isDestroyed() && !w.webContents.isLoading()) {
    pendingDeepLinkUrl = null;
    dispatchDeepLinkToWindow(parsed, w);
  } else {
    // Buffer cold-start deep links (macOS `open-url` before ready, or
    // Windows/Linux `process.argv`) until the renderer finishes loading.
    pendingDeepLinkUrl = rawUrl;
  }
}

/** Deliver any deep link that arrived before the main window finished loading. */
export function flushPendingDeepLink(w: BrowserWindow): void {
  if (!pendingDeepLinkUrl || w.isDestroyed()) return;
  const queued = pendingDeepLinkUrl;
  pendingDeepLinkUrl = null;
  handleDeepLink(queued, () => w);
}

/** Enforce single-instance so deep links from a second launch route back
 *  into the running window instead of spawning another process.
 *
 *  In dev mode (DEV_PORT set by `electron:dev`) we deliberately SKIP this
 *  check so a developer can run the dev build alongside the installed
 *  production app without it silently exiting on launch — the prod app
 *  and dev app share the same `appId`, so they fight for the same lock.
 *
 *  Returns `false` when the current process should immediately quit
 *  because another instance owns the lock. */
export function installSingleInstanceAndDeepLinks(
  getWindow: WindowAccessor,
): boolean {
  const isDev = !app.isPackaged && Boolean(process.env.DEV_PORT);
  const gotSingleInstanceLock = isDev ? true : app.requestSingleInstanceLock();
  if (!gotSingleInstanceLock) {
    app.quit();
    return false;
  }

  app.on("second-instance", (_event, argv) => {
    // On Windows/Linux the URL arrives as the last argv entry.
    const prefix = `${DEEP_LINK_SCHEME}://`;
    const maybeUrl = argv.find((a) => a.toLowerCase().startsWith(prefix));
    handleDeepLink(maybeUrl, getWindow);
    const w = getWindow();
    if (w && !w.isDestroyed()) {
      if (w.isMinimized()) w.restore();
      if (!w.isVisible()) w.show();
      w.focus();
    }
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleDeepLink(url, getWindow);
  });
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
  }

  // On Windows/Linux, a cold-start deep link arrives in process.argv.
  if (process.platform !== "darwin") {
    const prefix = `${DEEP_LINK_SCHEME}://`;
    const initialUrl = process.argv.find((a) =>
      a.toLowerCase().startsWith(prefix),
    );
    if (initialUrl) {
      handleDeepLink(initialUrl, getWindow);
    }
  }
  return true;
}
