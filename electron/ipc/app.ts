import { app, ipcMain, shell } from "electron";

import {
  checkForUpdates,
  getAppVersion,
  getUpdaterStatus,
  installDownloadedUpdate,
} from "../updater";

const ALLOWED_HTTPS_HOSTS = new Set([
  "github.com",
  "sso.vedgupta.in",
  "realtime-worker-api-prod.vedgupta.in",
  "copilot.vedgupta.in",
  "admin.copilot.vedgupta.in",
  "platform.openai.com",
  "console.deepgram.com",
  "openrouter.ai",
  "console.groq.com",
  "aistudio.google.com",
]);

const DEV_LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export async function openSafeExternalUrl(rawUrl: unknown): Promise<boolean> {
  if (typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isAllowedHttps =
      parsed.protocol === "https:" && ALLOWED_HTTPS_HOSTS.has(host);
    const isAllowedDevLocal =
      !app.isPackaged &&
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      DEV_LOCAL_HOSTS.has(host);
    if (!isAllowedHttps && !isAllowedDevLocal) {
      return false;
    }
    await shell.openExternal(parsed.toString());
    return true;
  } catch {
    return false;
  }
}

/** App lifecycle IPC: relaunch + updater + safe external URL opener.
 *
 *  Relaunch is needed after macOS Screen Recording permission changes
 *  because TCC state is cached per-process until the next launch. */
export function registerAppIpc(): void {
  ipcMain.handle("app-relaunch", () => {
    app.relaunch();
    app.exit(0);
  });

  ipcMain.handle("app:open-external", (_event, rawUrl: unknown) =>
    openSafeExternalUrl(rawUrl),
  );

  ipcMain.handle("updater:get-version", () => getAppVersion());

  ipcMain.handle("updater:get-status", () => getUpdaterStatus());

  ipcMain.handle("updater:check", () => checkForUpdates());

  ipcMain.handle("updater:install", () => {
    installDownloadedUpdate();
  });
}
