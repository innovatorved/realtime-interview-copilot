/** Main-process WebSocket proxy for BYOK STT (Deepgram & OpenAI Realtime).
 *
 *  Keeps API keys strictly inside the Electron main process so the renderer
 *  never receives plaintext credentials and packaged CSP never needs `wss:`. */

import { ipcMain } from "electron";

import type { ByokWsEvent, ByokWsOpenArgs, ByokWsSendArgs } from "../types";
import {
  ensureByokConfigLoaded,
  resolveStoredDeepgramToken,
  resolveStoredOpenAiSttToken,
} from "./byok-store";

const { scrubSecrets } = require("../../lib/byok-shared.mjs") as {
  scrubSecrets: (msg: string) => string;
};

interface ActiveSocket {
  ws: WebSocket;
  webContentsId: number;
}

const activeSockets = new Map<string, ActiveSocket>();
const hookedWsSenders = new Set<number>();

function ensureWsSenderCleanup(sender: Electron.WebContents): void {
  const wcId = sender.id;
  if (hookedWsSenders.has(wcId)) return;
  hookedWsSenders.add(wcId);
  sender.once("destroyed", () => {
    hookedWsSenders.delete(wcId);
    for (const [wsId, entry] of activeSockets.entries()) {
      if (entry.webContentsId === wcId) {
        try {
          entry.ws.close();
        } catch {
          /* ignore */
        }
        activeSockets.delete(wsId);
      }
    }
  });
}

function validateWsUrl(
  rawUrl: string,
  provider: ByokWsOpenArgs["provider"],
): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "ws:" && u.protocol !== "wss:") return false;
    if (provider === "openai-realtime") {
      return u.protocol === "wss:" && u.hostname === "api.openai.com";
    }
    return true;
  } catch {
    return false;
  }
}

export function registerByokWsIpc(): void {
  ipcMain.handle("byok:ws-open", async (event, args: ByokWsOpenArgs) => {
    const wsId = String(args?.wsId || "").trim();
    const provider = args?.provider;
    const url = String(args?.url || "").trim();

    if (
      !wsId ||
      (provider !== "deepgram" && provider !== "openai-realtime") ||
      !validateWsUrl(url, provider)
    ) {
      return { ok: false as const, error: "Invalid WebSocket STT request." };
    }

    await ensureByokConfigLoaded();
    if (event.sender.isDestroyed()) {
      return { ok: false as const, error: "Window closed." };
    }

    const token =
      provider === "deepgram"
        ? resolveStoredDeepgramToken()
        : resolveStoredOpenAiSttToken();
    if (!token) {
      return {
        ok: false as const,
        error:
          provider === "deepgram"
            ? "Deepgram API key not configured."
            : "OpenAI STT API key not configured.",
      };
    }

    ensureWsSenderCleanup(event.sender);
    const existing = activeSockets.get(wsId);
    if (existing) {
      try {
        existing.ws.close();
      } catch {
        /* ignore */
      }
      activeSockets.delete(wsId);
    }

    const protocols =
      provider === "deepgram"
        ? ["token", token]
        : ["realtime", `openai-insecure-api-key.${token}`];

    const emit = (payload: ByokWsEvent) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send("byok:ws-event", payload);
      }
    };

    try {
      const ws = new WebSocket(url, protocols);
      const entry: ActiveSocket = { ws, webContentsId: event.sender.id };
      activeSockets.set(wsId, entry);

      ws.addEventListener("open", () => {
        if (activeSockets.get(wsId) !== entry) return;
        emit({ wsId, type: "open" });
      });

      ws.addEventListener("message", (ev) => {
        if (activeSockets.get(wsId) !== entry) return;
        const data = typeof ev.data === "string" ? ev.data : "";
        if (data) {
          emit({ wsId, type: "message", data });
        }
      });

      ws.addEventListener("error", () => {
        if (activeSockets.get(wsId) !== entry) return;
        emit({
          wsId,
          type: "error",
          error:
            provider === "deepgram"
              ? "Deepgram WebSocket connection failed."
              : "OpenAI Realtime WebSocket connection failed.",
        });
      });

      ws.addEventListener("close", (ev) => {
        if (activeSockets.get(wsId) === entry) {
          activeSockets.delete(wsId);
        }
        emit({
          wsId,
          type: "close",
          code: ev.code,
          reason: scrubSecrets(ev.reason || ""),
        });
      });

      return { ok: true as const };
    } catch (err) {
      return {
        ok: false as const,
        error: scrubSecrets(err instanceof Error ? err.message : String(err)),
      };
    }
  });

  ipcMain.handle("byok:ws-send", (_event, args: ByokWsSendArgs) => {
    const wsId = String(args?.wsId || "").trim();
    const entry = activeSockets.get(wsId);
    if (!entry || entry.ws.readyState !== WebSocket.OPEN) {
      return { ok: false as const };
    }
    try {
      if (typeof args.data === "string") {
        entry.ws.send(args.data);
      } else if (args.data instanceof Uint8Array) {
        entry.ws.send(args.data);
      } else if (args.data instanceof ArrayBuffer) {
        entry.ws.send(new Uint8Array(args.data));
      } else {
        return { ok: false as const };
      }
      return { ok: true as const };
    } catch {
      return { ok: false as const };
    }
  });

  ipcMain.handle(
    "byok:ws-close",
    (_event, wsId: string, code?: number, reason?: string) => {
      const entry = activeSockets.get(String(wsId || "").trim());
      if (!entry) return { ok: true as const };
      activeSockets.delete(wsId);
      try {
        if (typeof code === "number") {
          entry.ws.close(code, reason);
        } else {
          entry.ws.close();
        }
      } catch {
        /* already closed */
      }
      return { ok: true as const };
    },
  );
}
