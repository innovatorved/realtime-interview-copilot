/** Main-process WebSocket proxy for BYOK STT (Deepgram & OpenAI Realtime).
 *
 *  Keeps API keys strictly inside the Electron main process so the renderer
 *  never receives plaintext credentials and packaged CSP never needs `wss:`. */

import { ipcMain } from "electron";

import type { ByokWsEvent, ByokWsOpenArgs, ByokWsSendArgs } from "../types";
import {
  ensureByokConfigLoaded,
  resolveStoredDeepgramConfig,
  resolveStoredOpenAiSttConfig,
} from "./byok-store";

const { isLoopbackHost, normalizeBasePath, safeHost, scrubSecrets } =
  require("../../lib/byok-shared.mjs") as {
    isLoopbackHost: (hostname: string) => boolean;
    normalizeBasePath: (pathname: string) => string;
    safeHost: (url: string) => string;
    scrubSecrets: (msg: string) => string;
  };

const DEFAULT_DEEPGRAM_WS_BASE_URL = "wss://api.deepgram.com";
const OPENAI_REALTIME_HOST = "api.openai.com";
const OPENAI_REALTIME_PATH = "/v1/realtime";

const ALLOWED_DEEPGRAM_QUERY_PARAMS = new Set([
  "model",
  "interim_results",
  "smart_format",
  "diarize",
  "language",
  "endpointing",
  "vad_events",
  "utterance_end_ms",
  "encoding",
  "sample_rate",
  "channels",
  "punctuate",
  "numerals",
  "profanity_filter",
  "redact",
  "keywords",
  "keyterm",
  "multichannel",
  "tier",
  "version",
  "detect_language",
  "no_delay",
  "mip_opt_out",
  "tag",
]);

const ALLOWED_OPENAI_REALTIME_QUERY_PARAMS = new Set(["intent", "model"]);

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

function resolveWsTargetUrl(
  rawUrl: string,
  provider: ByokWsOpenArgs["provider"],
  storedBaseUrl?: string,
): string | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "ws:" && u.protocol !== "wss:") return null;
  if (u.username || u.password || u.hash) return null;

  if (provider === "openai-realtime") {
    if (
      u.protocol !== "wss:" ||
      u.hostname.toLowerCase() !== OPENAI_REALTIME_HOST ||
      u.port ||
      normalizeBasePath(u.pathname) !== OPENAI_REALTIME_PATH
    ) {
      return null;
    }
    if (storedBaseUrl && safeHost(storedBaseUrl) !== OPENAI_REALTIME_HOST) {
      return null;
    }
    const target = new URL(
      `wss://${OPENAI_REALTIME_HOST}${OPENAI_REALTIME_PATH}`,
    );
    for (const [k, v] of u.searchParams.entries()) {
      if (!ALLOWED_OPENAI_REALTIME_QUERY_PARAMS.has(k)) {
        return null;
      }
      target.searchParams.append(k, v);
    }
    return target.toString();
  }

  let storedUrl: URL;
  try {
    storedUrl = new URL(storedBaseUrl?.trim() || DEFAULT_DEEPGRAM_WS_BASE_URL);
  } catch {
    return null;
  }

  let expectedProtocol: "ws:" | "wss:";
  if (storedUrl.protocol === "http:" || storedUrl.protocol === "ws:") {
    expectedProtocol = "ws:";
  } else if (storedUrl.protocol === "https:" || storedUrl.protocol === "wss:") {
    expectedProtocol = "wss:";
  } else {
    return null;
  }

  if (expectedProtocol === "ws:" && !isLoopbackHost(storedUrl.hostname)) {
    return null;
  }
  if (u.protocol === "ws:" && !isLoopbackHost(u.hostname)) {
    return null;
  }

  const expectedHost = storedUrl.host.toLowerCase();
  if (
    u.protocol !== expectedProtocol ||
    u.host.toLowerCase() !== expectedHost
  ) {
    return null;
  }

  const storedPath = normalizeBasePath(storedUrl.pathname);
  const expectedPath = storedPath.endsWith("/v1/listen")
    ? storedPath
    : `${storedPath}/v1/listen`;
  if (normalizeBasePath(u.pathname) !== expectedPath) {
    return null;
  }

  const target = new URL(`${expectedProtocol}//${expectedHost}${expectedPath}`);
  for (const [k, v] of u.searchParams.entries()) {
    if (!ALLOWED_DEEPGRAM_QUERY_PARAMS.has(k)) {
      return null;
    }
    target.searchParams.append(k, v);
  }
  return target.toString();
}

export function registerByokWsIpc(): void {
  ipcMain.handle("byok:ws-open", async (event, args: ByokWsOpenArgs) => {
    const wsId = String(args?.wsId || "").trim();
    const provider = args?.provider;
    const url = String(args?.url || "").trim();

    if (
      !wsId ||
      (provider !== "deepgram" && provider !== "openai-realtime") ||
      !url
    ) {
      return { ok: false as const, error: "Invalid WebSocket STT request." };
    }

    await ensureByokConfigLoaded();
    if (event.sender.isDestroyed()) {
      return { ok: false as const, error: "Window closed." };
    }

    const stored =
      provider === "deepgram"
        ? resolveStoredDeepgramConfig()
        : resolveStoredOpenAiSttConfig();
    if (!stored?.token) {
      return {
        ok: false as const,
        error:
          provider === "deepgram"
            ? "Deepgram API key not configured."
            : "OpenAI STT API key not configured.",
      };
    }

    const targetUrl = resolveWsTargetUrl(url, provider, stored.baseUrl);
    if (!targetUrl) {
      return { ok: false as const, error: "Invalid WebSocket STT request." };
    }
    const token = stored.token;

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
      const ws = new WebSocket(targetUrl, protocols);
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

  ipcMain.on("byok:ws-send", (_event, args: ByokWsSendArgs) => {
    const wsId = String(args?.wsId || "").trim();
    const entry = activeSockets.get(wsId);
    if (!entry || entry.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      if (typeof args.data === "string") {
        entry.ws.send(args.data);
      } else if (args.data instanceof Uint8Array) {
        entry.ws.send(args.data);
      } else if (args.data instanceof ArrayBuffer) {
        entry.ws.send(new Uint8Array(args.data));
      }
    } catch {
      /* ignore */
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
