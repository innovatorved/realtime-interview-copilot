import {
  app,
  BrowserWindow,
  globalShortcut,
  screen,
  session,
  shell,
  systemPreferences,
} from "electron";
import * as fs from "fs";
import * as path from "path";
import { pathToFileURL } from "url";

import {
  flushPendingDeepLink,
  installSingleInstanceAndDeepLinks,
} from "./deepLink";
import { registerAppIpc } from "./ipc/app";
import { initByokConfig, registerByokIpc } from "./ipc/byok";
import { registerCaptureAndAskShortcut, registerScreenIpc } from "./ipc/screen";
import {
  attachWindowFocusNotifier,
  registerStealthShortcut,
  registerWindowIpc,
} from "./ipc/window";
import {
  installCsp,
  installOriginHeaderInjection,
  pickCsp,
} from "./security/csp";
import {
  installDisplayMediaHandler,
  installPermissionRequestHandler,
} from "./security/permissions";
import { isTrustedOrigin } from "./security/origin";
import { logDesktopLifecycle, shutdownPostHogLogs } from "./posthog-logs";
import { initAutoUpdater } from "./updater";
import {
  loadRestoredBounds,
  loadWindowState,
  readStateValue,
  trackWindowState,
  writeStateValue,
} from "./windowState";

let mainWindow: BrowserWindow | null = null;

function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

// Disable Windows MediaFoundation video capture when problematic on older drivers
if (process.platform === "win32") {
  app.commandLine.appendSwitch(
    "disable-features",
    "MediaFoundationVideoCapture",
  );
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolveIconPath(): string {
  const fileName =
    process.platform === "win32" ? "favicon.ico" : "android-chrome-512x512.png";
  const candidates = [
    path.join(__dirname, "../public/icons", fileName),
    path.join(__dirname, "../out/icons", fileName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function loadDisplayName(): string {
  const candidates = [
    path.join(__dirname, "../package.json"),
    path.join(app.getAppPath(), "package.json"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as {
          build?: { productName?: string };
        };
        const name = parsed.build?.productName;
        if (typeof name === "string" && name.length > 0) {
          return name;
        }
      }
    } catch {
      /* try next candidate */
    }
  }
  return "Meeting Copilot";
}

async function createWindow() {
  const { width } = screen.getPrimaryDisplay().workAreaSize;
  const iconPath = resolveIconPath();

  // Restore last session's window position (and size when the renderer
  // doesn't override it) and overlay pin preference. Falls back to the
  // historical top-center default on first run.
  const restored = loadRestoredBounds();
  const savedAlwaysOnTop = loadWindowState().alwaysOnTop;
  const defaultWidth = 1000;
  const defaultHeight = 600;

  mainWindow = new BrowserWindow({
    width: restored?.width ?? defaultWidth,
    height: restored?.height ?? defaultHeight,
    x: restored?.x ?? Math.floor((width - defaultWidth) / 2),
    y: restored?.y ?? 0,
    frame: false,
    resizable: true,
    transparent: true,
    alwaysOnTop: savedAlwaysOnTop !== false,
    backgroundColor: "#00000000",
    hasShadow: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      sandbox: true,
      backgroundThrottling: false,
    },
    skipTaskbar: false,
    show: false,
  });

  trackWindowState(mainWindow);
  attachWindowFocusNotifier(mainWindow);

  const isDev = !app.isPackaged && Boolean(process.env.DEV_PORT);
  installCsp(mainWindow.webContents.session, pickCsp(!isDev));
  installOriginHeaderInjection(mainWindow.webContents.session);

  if (process.platform === "darwin") {
    mainWindow.setWindowButtonVisibility(false);
    try {
      mainWindow.setContentProtection(true);
    } catch {
      // Content protection not available
    }
    // Only follow across macOS Spaces / fullscreen apps if the user explicitly
    // opted in via Settings (off by default so switching Desktops doesn't pull
    // the window onto every screen).
    if (loadWindowState().visibleOnAllWorkspaces === true) {
      try {
        mainWindow.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
        });
      } catch {
        // Not supported on this macOS version
      }
    }
  }

  if (process.platform === "win32" || process.platform === "linux") {
    try {
      mainWindow.setContentProtection(true);
    } catch {
      // Content protection not available on this platform
    }
  }

  // Lock navigation to trusted origins and attach lifecycle listeners BEFORE
  // loading content so `ready-to-show` is never missed and initial navigation
  // is guarded from the start.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedOrigin(url)) {
      event.preventDefault();
      shell.openExternal(url).catch((e) => console.error("openExternal:", e));
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isTrustedOrigin(url)) {
      return { action: "allow" };
    }
    shell.openExternal(url).catch((e) => console.error("openExternal:", e));
    return { action: "deny" };
  });

  mainWindow.once("ready-to-show", () => {
    // Whole-window opacity is not used for "see-through" (that is CSS backdrop only).
    mainWindow?.setOpacity(1);
    mainWindow?.show();
  });

  mainWindow.webContents.on("did-finish-load", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      flushPendingDeepLink(mainWindow);
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  const buildPath = path.join(app.getAppPath(), "out");
  // Auto-open DevTools when ANY of these signal a debug session:
  //   - `isDev` (renderer pointed at `next dev`)
  //   - `ELECTRON_DEBUG=true`
  // Detached mode so the overlay window keeps its declared 1000×600
  // even with DevTools visible — otherwise DevTools docks inside and
  // steals half the UI.
  const debugMode = isDev || process.env.ELECTRON_DEBUG === "true";

  const devPort = process.env.DEV_PORT || "3000";
  const indexFile = path.join(buildPath, "index.html");
  try {
    if (isDev) {
      const devUrl = `http://localhost:${devPort}`;
      await mainWindow.loadURL(devUrl);
    } else {
      await mainWindow.loadFile(indexFile);
    }
    logDesktopLifecycle("desktop_window_loaded", {
      source: isDev ? "development_server" : "static_export",
    });
    if (debugMode) {
      mainWindow.webContents.openDevTools({ mode: "detach" });
    }
  } catch (error) {
    console.error("Error loading window content:", error);
    mainWindow.show();
    const safeMsg = escapeHtml(
      error instanceof Error ? error.message : String(error),
    );
    // Render via data URL with an explicit charset; content is fully escaped.
    // The retry button reloads the real target (dev URL / index.html) so a
    // transient failure (e.g. `next dev` not up yet) is recoverable in-app.
    const retryTarget = isDev
      ? `http://localhost:${devPort}`
      : pathToFileURL(indexFile).href;
    mainWindow.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        `<!doctype html><html><body style="font-family:system-ui;background:#141210;color:#edeceb;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0"><div style="text-align:center;max-width:32rem;padding:2rem"><h1 style="font-size:1.1rem;margin:0 0 .5rem">Error loading application</h1><p style="opacity:.7;font-size:.85rem;margin:0 0 1.25rem">${safeMsg}</p><button onclick="location.href='${retryTarget}'" style="background:#34d399;color:#0a0a0a;border:none;padding:.55rem 1.1rem;border-radius:.5rem;font-weight:600;font-size:.85rem;cursor:pointer">Retry</button></div></body></html>`,
      )}`,
    );
  }

  setTimeout(() => {
    if (mainWindow && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  }, 3000);
}

// Acquire single-instance lock before wiring app lifecycle or IPC handlers so
// a second launch exits cleanly without registering startup work.
if (installSingleInstanceAndDeepLinks(getMainWindow)) {
  app.whenReady().then(async () => {
    app.setName(loadDisplayName());
    initByokConfig();
    logDesktopLifecycle("desktop_app_ready", { is_packaged: app.isPackaged });
    if (process.platform === "darwin" && app.dock) {
      const dockIcon = resolveIconPath();
      if (fs.existsSync(dockIcon)) {
        try {
          app.dock.setIcon(dockIcon);
        } catch {
          /* ignore dock icon errors */
        }
      }
    }

    installPermissionRequestHandler(session.defaultSession);
    installDisplayMediaHandler(session.defaultSession);

    // On macOS, proactively request microphone access so the OS-level TCC
    // dialog appears at app launch rather than the first time the user
    // holds Space. We AWAIT this so the permission is resolved before any
    // renderer code calls getUserMedia — otherwise the renderer races the
    // dialog and gets NotAllowedError.
    if (process.platform === "darwin") {
      const micStatus = systemPreferences.getMediaAccessStatus("microphone");
      if (micStatus === "not-determined") {
        try {
          await systemPreferences.askForMediaAccess("microphone");
        } catch {
          /* user denied — renderer will surface the error on first use */
        }
      } else if (micStatus === "denied" || micStatus === "restricted") {
        // Nudge the user toward System Settings only ONCE per install.
        // Force-opening the privacy pane on every launch felt hijacky and
        // gave no way to opt out; the in-app mic UI still surfaces a clear
        // error on first use afterwards.
        const nudgeAt = readStateValue<string>("micSettingsNudgeAt");
        if (!nudgeAt) {
          writeStateValue("micSettingsNudgeAt", new Date().toISOString());
          shell
            .openExternal(
              "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
            )
            .catch(() => {
              /* best-effort deep link */
            });
        }
      }
    }

    createWindow().catch((error) => {
      console.error("Failed to create Electron window:", error);
      app.quit();
    });

    initAutoUpdater(getMainWindow);

    registerCaptureAndAskShortcut(getMainWindow);
    registerStealthShortcut(getMainWindow);

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  registerWindowIpc(getMainWindow);
  registerScreenIpc(getMainWindow);
  registerAppIpc();
  registerByokIpc();

  let isQuitting = false;
  app.on("before-quit", (event) => {
    if (isQuitting) return;
    isQuitting = true;
    event.preventDefault();
    logDesktopLifecycle("desktop_app_quitting");
    void shutdownPostHogLogs().finally(() => app.quit());
  });

  app.on("will-quit", () => {
    if (!app.isReady()) return;
    try {
      globalShortcut.unregisterAll();
    } catch (err) {
      console.error("Failed to unregister global shortcuts:", err);
    }
  });
}

// Log and swallow top-level errors so a single failing handler does not
// crash the whole process silently. Keep messages generic to avoid leaking
// tokens from thrown errors.
process.on("uncaughtException", (err) => {
  console.error("[electron main] uncaughtException:", err?.message ?? err);
});
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error("[electron main] unhandledRejection:", msg);
});
