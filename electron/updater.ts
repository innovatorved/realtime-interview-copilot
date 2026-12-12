import { app, BrowserWindow, dialog } from "electron";
import {
  autoUpdater,
  type ProgressInfo,
  type UpdateInfo,
} from "electron-updater";

import type { UpdaterStatusPayload as UpdaterStatus } from "./types";

let status: UpdaterStatus = { type: "idle" };
let latestKnownVersion: string | undefined;
let getMainWindow: () => BrowserWindow | null = () => null;
let errorEmittedForCurrentCheck = false;
let inflightCheck: Promise<UpdaterStatus> | null = null;
let installingUpdate = false;

export function isInstallingUpdate(): boolean {
  return installingUpdate;
}

// Unsigned macOS beta builds cannot apply Squirrel.Mac updates in-app (macOS
// rejects unsigned code signatures after downloading the full ZIP). On macOS we
// still check GitHub Releases for the latest version, report it cleanly in
// Settings → App & Updates, and direct users to GitHub Releases or Homebrew.
const isManualMacUpdates = process.platform === "darwin";

function broadcastStatus(next: UpdaterStatus): void {
  status = next;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send("updater:status", next);
    }
  }
}

export function getAppVersion(): string {
  return app.getVersion();
}

export function getUpdaterStatus(): UpdaterStatus {
  return status;
}

export function initAutoUpdater(
  mainWindowGetter: () => BrowserWindow | null,
): void {
  if (!app.isPackaged) return;

  getMainWindow = mainWindowGetter;
  autoUpdater.autoDownload = !isManualMacUpdates;
  autoUpdater.autoInstallOnAppQuit = !isManualMacUpdates;

  autoUpdater.on("checking-for-update", () => {
    broadcastStatus({ type: "checking" });
  });

  autoUpdater.on("update-available", (info: UpdateInfo) => {
    latestKnownVersion = info.version;
    broadcastStatus({
      type: "available",
      version: info.version,
      manualOnly: isManualMacUpdates,
    });
  });

  autoUpdater.on("update-not-available", (info: UpdateInfo) => {
    latestKnownVersion = info.version;
    broadcastStatus({ type: "not-available", version: info.version });
  });

  autoUpdater.on("download-progress", (progress: ProgressInfo) => {
    broadcastStatus({
      type: "downloading",
      version: latestKnownVersion,
      percent: progress.percent,
      transferred: progress.transferred,
      total: progress.total,
      bytesPerSecond: progress.bytesPerSecond,
    });
  });

  autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
    latestKnownVersion = info.version;
    broadcastStatus({ type: "downloaded", version: info.version });
    const win = getMainWindow();
    const dialogOptions = {
      type: "info" as const,
      title: "Update ready",
      message: `Version ${info.version} has been downloaded.`,
      detail: "Restart the app to apply the update.",
      buttons: ["Restart now", "Later"],
      defaultId: 0,
      cancelId: 1,
    };
    const dialogPromise =
      win && !win.isDestroyed()
        ? dialog.showMessageBox(win, dialogOptions)
        : dialog.showMessageBox(dialogOptions);
    void dialogPromise.then(({ response }) => {
      if (response === 0) {
        installingUpdate = true;
        autoUpdater.quitAndInstall(false, true);
      }
    });
  });

  autoUpdater.on("error", (err: Error) => {
    errorEmittedForCurrentCheck = true;
    const msg = err?.message ?? String(err);
    console.error("[updater]", msg);
    broadcastStatus({ type: "error", message: msg });
  });

  setTimeout(() => {
    void checkForUpdates();
  }, 30_000);

  // Re-check periodically so long-running sessions (the app is meant to
  // stay open all day) still pick up new releases. Skipped while an
  // update is already downloaded — restarting is the user's call.
  const RECHECK_INTERVAL_MS = 8 * 60 * 60 * 1000;
  setInterval(() => {
    if (status.type === "downloaded" || status.type === "downloading") return;
    void checkForUpdates();
  }, RECHECK_INTERVAL_MS);
}

export async function checkForUpdates(): Promise<UpdaterStatus> {
  if (!app.isPackaged) {
    const devStatus: UpdaterStatus = {
      type: "not-available",
      version: app.getVersion(),
    };
    broadcastStatus(devStatus);
    return devStatus;
  }
  if (status.type === "downloading" || status.type === "downloaded") {
    return status;
  }
  if (inflightCheck) return inflightCheck;
  inflightCheck = (async () => {
    errorEmittedForCurrentCheck = false;
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      if (!errorEmittedForCurrentCheck) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[updater] check failed:", msg);
        broadcastStatus({ type: "error", message: msg });
      }
    }
    return status;
  })().finally(() => {
    inflightCheck = null;
  });
  return inflightCheck;
}

export function installDownloadedUpdate(): void {
  if (!app.isPackaged) {
    app.relaunch();
    app.exit(0);
    return;
  }
  if (isManualMacUpdates || status.type !== "downloaded") {
    return;
  }
  installingUpdate = true;
  autoUpdater.quitAndInstall(false, true);
}
