import { desktopCapturer, type Session } from "electron";
import { isTrustedOrigin } from "./origin";

/** Auto-grant media / display-capture permissions for our own app so the
 *  first getDisplayMedia() call does not silently fail. The OS-level
 *  Screen Recording permission (macOS) is still enforced by the system.
 *
 *  Only grants when the request comes from our own trusted renderer
 *  origin; OS-level Screen Recording / Microphone prompts still gate
 *  actual access. */
export function installPermissionRequestHandler(s: Session): void {
  s.setPermissionRequestHandler((wc, permission, callback, details) => {
    const origin = details?.requestingUrl || wc.getURL() || "";
    if (!isTrustedOrigin(origin)) {
      callback(false);
      return;
    }
    if (permission === "media" || permission === "display-capture") {
      callback(true);
      return;
    }
    callback(false);
  });

  /** Synchronous permission check handler — required in packaged builds
   *  where the page loads from file:// / app://.
   *
   *  Packaged file:// pages pass an opaque "null" requestingOrigin here, so
   *  we resolve the full URL from details.requestingUrl or wc.getURL() and
   *  fail closed when the URL is missing or untrusted. */
  s.setPermissionCheckHandler((wc, permission, _requestingOrigin, details) => {
    if (permission === "media" || permission === "display-capture") {
      const url = details?.requestingUrl || wc?.getURL() || "";
      return isTrustedOrigin(url);
    }
    return false;
  });
}

/** Route renderer getDisplayMedia() calls to system audio loopback, so we
 *  capture loudspeaker output natively without requiring BlackHole /
 *  VB-Audio virtual devices. We still attach the primary screen as the
 *  required video source (Chromium rejects audio-only display media) and
 *  the renderer immediately stops the video track. */
export function installDisplayMediaHandler(s: Session): void {
  s.setDisplayMediaRequestHandler(
    async (request, callback) => {
      const origin = request.frame?.url || "";
      if (!isTrustedOrigin(origin)) {
        callback({});
        return;
      }
      try {
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: 0, height: 0 },
        });
        if (sources.length === 0) {
          callback({});
          return;
        }
        callback({ video: sources[0], audio: "loopback" });
      } catch (err) {
        console.error("Failed to provide loopback audio source:", err);
        callback({});
      }
    },
    { useSystemPicker: false },
  );
}
