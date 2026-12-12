import { app } from "electron";
import * as path from "path";
import { pathToFileURL } from "url";

/** Origin trust check shared by navigation gating, window-open gating, and
 *  the permission request handler.
 *
 *  Trusted origins are:
 *   - `file://` inside the app's packaged `out/` directory
 *   - `http(s)://localhost` / `127.0.0.1` ONLY in dev mode (`!app.isPackaged && DEV_PORT`)
 *
 *  Anything else (random http(s) host, custom scheme, malformed URL) is
 *  rejected so a hijacked link in the renderer cannot navigate the main
 *  window to a third-party origin or request privileged Electron APIs. */
export function isTrustedOrigin(originUrl: string): boolean {
  try {
    const u = new URL(originUrl);
    if (u.protocol === "file:") {
      const outDirUrl = pathToFileURL(
        path.join(app.getAppPath(), "out"),
      ).href.replace(/\/+$/, "");
      const candidate =
        process.platform === "win32" ? u.href.toLowerCase() : u.href;
      const expected =
        process.platform === "win32" ? outDirUrl.toLowerCase() : outDirUrl;
      return candidate === expected || candidate.startsWith(`${expected}/`);
    }
    const isDev = !app.isPackaged && Boolean(process.env.DEV_PORT);
    if (isDev && (u.protocol === "http:" || u.protocol === "https:")) {
      if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return true;
    }
    return false;
  } catch {
    return false;
  }
}
