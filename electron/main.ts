import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  systemPreferences,
  Tray,
} from "electron";
import * as fs from "fs";
import * as path from "path";

import {
  flushPendingDeepLink,
  installSingleInstanceAndDeepLinks,
} from "./deepLink";
import { openSafeExternalUrl, registerAppIpc } from "./ipc/app";
import { initByokConfig, registerByokIpc } from "./ipc/byok";
import { registerScreenIpc } from "./ipc/screen";
import {
  initGlobalShortcuts,
  registerShortcutsIpc,
} from "./ipc/shortcuts";
import {
  applyOverlayPinBehavior,
  attachWindowFocusNotifier,
  isStealthActive,
  registerWindowIpc,
  revealWindowInactive,
  toggleStealthMode,
  toggleWindowVisibility,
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
import { initAutoUpdater, isInstallingUpdate } from "./updater";
import {
  loadRestoredBounds,
  loadWindowState,
  readStateValue,
  trackWindowState,
  writeStateValue,
} from "./windowState";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

function resolveTrayIconPath(): string {
  const candidates = [
    path.join(__dirname, "../public/icons/favicon-32x32.png"),
    path.join(__dirname, "../out/icons/favicon-32x32.png"),
    path.join(__dirname, "../public/icons/android-chrome-512x512.png"),
    path.join(__dirname, "../out/icons/android-chrome-512x512.png"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

/** macOS menu bar icon for the LSUIElement/accessory overlay app so users can
 *  always show/hide, pin, toggle no-focus mode, or quit even without a Dock icon. */
function initMacTray(): void {
  if (process.platform !== "darwin" || tray) return;
  try {
    const iconPath = resolveTrayIconPath();
    const img = nativeImage
      .createFromPath(iconPath)
      .resize({ width: 18, height: 18 });
    tray = new Tray(img);
    tray.setToolTip(loadDisplayName());

    const openMenu = () => {
      const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      const visible = w ? w.isVisible() : false;
      const pinned = w ? w.isAlwaysOnTop() : loadWindowState().alwaysOnTop !== false;
      const stealth = isStealthActive();

      const menu = Menu.buildFromTemplate([
        {
          label: visible ? "Hide Overlay (⌘⇧H)" : "Show Overlay (⌘⇧H)",
          click: () => {
            if (w) {
              toggleWindowVisibility(w);
            } else {
              void createWindow();
            }
          },
        },
        { type: "separator" },
        {
          label: "Pin on Top & Follow Fullscreen",
          type: "checkbox",
          checked: pinned,
          click: () => {
            if (!w) return;
            const next = !w.isAlwaysOnTop();
            writeStateValue("alwaysOnTop", next);
            applyOverlayPinBehavior(w, next);
          },
        },
        {
          label: "No-Focus Mode (⌘⇧E)",
          type: "checkbox",
          checked: stealth,
          click: () => {
            if (w) toggleStealthMode(w);
          },
        },
        { type: "separator" },
        {
          label: `Quit ${loadDisplayName()}`,
          accelerator: "Command+Q",
          click: () => app.quit(),
        },
      ]);
      tray?.popUpContextMenu(menu);
    };

    tray.on("click", openMenu);
    tray.on("right-click", openMenu);
  } catch (err) {
    console.warn("[electron main] Failed to initialize macOS menu bar tray:", err);
  }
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

  const win = new BrowserWindow({
    width: restored?.width ?? defaultWidth,
    height: restored?.height ?? defaultHeight,
    x: restored?.x ?? Math.floor((width - defaultWidth) / 2),
    y: restored?.y ?? 0,
    frame: false,
    resizable: true,
    fullscreenable: false,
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
  mainWindow = win;

  trackWindowState(win);
  attachWindowFocusNotifier(win);

  const isDev = !app.isPackaged && Boolean(process.env.DEV_PORT);

  try {
    win.setContentProtection(true);
  } catch {
    // Content protection not available on this platform
  }

  if (process.platform === "darwin") {
    win.setWindowButtonVisibility(false);
  }
  applyOverlayPinBehavior(win, savedAlwaysOnTop !== false);

  // Lock navigation to trusted origins and attach lifecycle listeners BEFORE
  // loading content so `ready-to-show` is never missed and initial navigation
  // is guarded from the start.
  win.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedOrigin(url)) {
      event.preventDefault();
      void openSafeExternalUrl(url).catch((e) =>
        console.error("openExternal:", e),
      );
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isTrustedOrigin(url)) {
      void openSafeExternalUrl(url).catch((e) =>
        console.error("openExternal:", e),
      );
    }
    return { action: "deny" };
  });

  let showFallbackTimer: ReturnType<typeof setTimeout> | null = setTimeout(
    () => {
      showFallbackTimer = null;
      if (!win.isDestroyed() && !win.isVisible()) {
        win.show();
        applyOverlayPinBehavior(win, savedAlwaysOnTop !== false);
      }
    },
    3000,
  );
  const clearShowFallback = () => {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
      showFallbackTimer = null;
    }
  };

  win.once("ready-to-show", () => {
    clearShowFallback();
    if (win.isDestroyed()) return;
    // Whole-window opacity is not used for "see-through" (that is CSS backdrop only).
    win.setOpacity(1);
    win.show();
    applyOverlayPinBehavior(win, savedAlwaysOnTop !== false);
  });

  win.webContents.on("did-finish-load", () => {
    if (!win.isDestroyed()) {
      flushPendingDeepLink(win);
    }
  });

  win.on("closed", () => {
    clearShowFallback();
    if (mainWindow === win) {
      mainWindow = null;
    }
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
      await win.loadURL(devUrl);
    } else {
      await win.loadFile(indexFile);
    }
    if (win.isDestroyed()) return;
    logDesktopLifecycle("desktop_window_loaded", {
      source: isDev ? "development_server" : "static_export",
    });
    if (debugMode) {
      win.webContents.openDevTools({ mode: "detach" });
    }
  } catch (error) {
    console.error("Error loading window content:", error);
    if (win.isDestroyed()) return;
    clearShowFallback();
    win.show();
    const safeMsg = escapeHtml(
      error instanceof Error ? error.message : String(error),
    );
    const retryBlock = isDev
      ? `<a href="${escapeHtml(`http://localhost:${devPort}`)}" style="display:inline-block;background:#34d399;color:#0a0a0a;text-decoration:none;padding:.55rem 1.1rem;border-radius:.5rem;font-weight:600;font-size:.85rem">Retry</a>`
      : `<p style="opacity:.55;font-size:.78rem;margin:0">Please quit and relaunch the app.</p>`;
    void win
      .loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(
          `<!doctype html><html><body style="font-family:system-ui;background:#141210;color:#edeceb;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0"><div style="text-align:center;max-width:32rem;padding:2rem"><h1 style="font-size:1.1rem;margin:0 0 .5rem">Error loading application</h1><p style="opacity:.7;font-size:.85rem;margin:0 0 1.25rem">${safeMsg}</p>${retryBlock}</div></body></html>`,
        )}`,
      )
      .catch(() => {
        /* fallback render best-effort */
      });
  }
}

// Acquire single-instance lock before wiring app lifecycle or IPC handlers so
// a second launch exits cleanly without registering startup work.
if (installSingleInstanceAndDeepLinks(getMainWindow)) {
  app.whenReady().then(async () => {
    app.setName(loadDisplayName());
    await initByokConfig();
    logDesktopLifecycle("desktop_app_ready", { is_packaged: app.isPackaged });
    if (process.platform === "darwin") {
      // Run as a macOS accessory/LSUIElement overlay so pinned windows stay
      // natively above fullscreen apps (Chrome, Zoom, Safari, VS Code) and
      // clicking the overlay never swipes Spaces back to Desktop 1.
      try {
        app.setActivationPolicy("accessory");
      } catch {
        /* ignore if unsupported */
      }
      if (app.dock) {
        try {
          app.dock.hide();
        } catch {
          /* ignore dock hide errors */
        }
      }
      initMacTray();
    }

    const isDev = !app.isPackaged && Boolean(process.env.DEV_PORT);
    installCsp(session.defaultSession, pickCsp(!isDev));
    installOriginHeaderInjection(session.defaultSession);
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

    initGlobalShortcuts(getMainWindow);

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow().catch((error) => {
          console.error("Failed to recreate Electron window:", error);
        });
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        revealWindowInactive(mainWindow);
      }
    });
  }).catch((error) => {
    console.error("Failed during Electron startup:", error);
    app.quit();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  registerWindowIpc(getMainWindow);
  registerScreenIpc(getMainWindow);
  registerShortcutsIpc(getMainWindow);
  registerAppIpc();
  registerByokIpc();

  let isQuitting = false;
  app.on("before-quit", (event) => {
    if (isQuitting || isInstallingUpdate()) return;
    isQuitting = true;
    event.preventDefault();
    logDesktopLifecycle("desktop_app_quitting");
    void shutdownPostHogLogs().finally(() => app.quit());
  });

  app.on("will-quit", () => {
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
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
