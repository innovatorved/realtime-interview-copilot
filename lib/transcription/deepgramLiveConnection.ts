/** Deepgram SDK v5 live WebSocket helpers for browser + Electron renderers.
 *
 *  Supports BYOK: when a custom `baseUrl` is supplied, opens a raw WebSocket
 *  (needed for self-hosted / proxy Deepgram endpoints). Otherwise uses the
 *  official SDK client against api.deepgram.com. */

import { DeepgramClient } from "@deepgram/sdk";
import { deepgramWssUrl } from "@/lib/byok-local";

export interface DeepgramProjectKeyResponse {
  key: string;
}

/** Minimal surface we use from `listen.v1.connect()` or the BYOK WebSocket shim. */
export interface DeepgramLiveConnection {
  on: (event: string, callback: (...args: unknown[]) => void) => void;
  connect: () => DeepgramLiveConnection;
  waitForOpen: () => Promise<unknown>;
  sendMedia: (message: Blob) => void;
  sendCloseStream: (message: { type: string }) => void;
  close: () => void;
}

export interface DeepgramLiveOptions {
  model?: string;
  pipeline?: "system" | "mic";
}

export interface ByokListenOptions {
  baseUrl: string;
  token: string;
  model?: string;
  /** System-audio uses diarize + multi-lang; Ask mic uses a simpler query. */
  pipeline?: "system" | "mic";
}

function wrapWebSocket(ws: WebSocket): DeepgramLiveConnection {
  const handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
  let openPromise: Promise<void> | null = null;

  const emit = (event: string, ...args: unknown[]) => {
    for (const fn of handlers[event] ?? []) {
      fn(...args);
    }
  };

  ws.addEventListener("open", () => emit("open"));
  ws.addEventListener("close", (ev) => emit("close", ev));
  ws.addEventListener("error", (ev) => emit("error", ev));
  ws.addEventListener("message", (ev) => {
    try {
      const data =
        typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
      emit("message", data);
    } catch {
      /* ignore malformed frames */
    }
  });

  return {
    on(event, callback) {
      if (!handlers[event]) handlers[event] = [];
      handlers[event].push(callback);
      return this;
    },
    connect() {
      return this;
    },
    waitForOpen() {
      if (ws.readyState === WebSocket.OPEN) return Promise.resolve();
      if (!openPromise) {
        openPromise = new Promise((resolve, reject) => {
          if (ws.readyState === WebSocket.CLOSED) {
            reject(new Error("WebSocket closed before open"));
            return;
          }
          const onOpen = () => {
            ws.removeEventListener("error", onErr);
            resolve();
          };
          const onErr = () => {
            ws.removeEventListener("open", onOpen);
            reject(new Error("WebSocket failed to open"));
          };
          ws.addEventListener("open", onOpen, { once: true });
          ws.addEventListener("error", onErr, { once: true });
        });
      }
      return openPromise;
    },
    sendMedia(message: Blob) {
      if (ws.readyState === WebSocket.OPEN) ws.send(message);
    },
    sendCloseStream() {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "CloseStream" }));
      }
    },
    close() {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    },
  };
}

function buildByokQueryString(options: ByokListenOptions): string {
  const model = options.model?.trim() || "nova-3";
  if (options.pipeline === "mic") {
    return new URLSearchParams({
      model,
      interim_results: "true",
      smart_format: "true",
    }).toString();
  }
  return new URLSearchParams({
    model,
    diarize: "true",
    language: "multi",
    smart_format: "true",
    interim_results: "true",
    endpointing: "450",
    vad_events: "true",
    utterance_end_ms: "1000",
  }).toString();
}

/** Open a live listen connection using BYOK credentials (supports custom base URL). */
export function connectDeepgramLiveByok(
  options: ByokListenOptions,
): DeepgramLiveConnection {
  const qs = buildByokQueryString(options);
  const url = deepgramWssUrl(options.baseUrl, qs);
  const ws = new WebSocket(url, ["token", options.token]);
  return wrapWebSocket(ws);
}

export async function connectDeepgramLive(
  apiKey: string,
  options: DeepgramLiveOptions = {},
): Promise<DeepgramLiveConnection> {
  const deepgram = new DeepgramClient({ apiKey });
  const pipeline = options.pipeline ?? "system";
  const conn = await deepgram.listen.v1.connect({
    Authorization: apiKey,
    model: options.model ?? "nova-3",
    interim_results: "true",
    smart_format: "true",
    ...(pipeline === "system"
      ? {
          diarize: "true",
          vad_events: "true",
          utterance_end_ms: "1000",
        }
      : {}),
  });
  return conn as DeepgramLiveConnection;
}

/** Prefer SDK for standard Deepgram hosts; raw WebSocket for custom proxies. */
export async function connectDeepgramLiveFromByok(
  cfg: ByokListenOptions,
): Promise<DeepgramLiveConnection> {
  const host = (() => {
    try {
      return new URL(cfg.baseUrl).host.toLowerCase();
    } catch {
      return "";
    }
  })();
  const isStandardDeepgram =
    host === "api.deepgram.com" || host === "api.eu.deepgram.com";
  if (isStandardDeepgram) {
    return connectDeepgramLive(cfg.token, {
      model: cfg.model ?? "nova-3",
      pipeline: cfg.pipeline,
    });
  }
  return Promise.resolve(connectDeepgramLiveByok(cfg));
}

export function startDeepgramLiveConnection(
  conn: DeepgramLiveConnection,
): void {
  conn.connect();
}

export function closeDeepgramLive(conn: DeepgramLiveConnection): void {
  try {
    conn.sendCloseStream({ type: "CloseStream" });
  } catch {
    /* already closed */
  }
  try {
    conn.close();
  } catch {
    /* already closed */
  }
}

export interface DeepgramResultsMessage {
  type?: string;
  is_final?: boolean;
  speech_final?: boolean;
  channel?: {
    speaker?: number;
    alternatives?: Array<{
      transcript?: string;
      words?: Array<{
        word: string;
        punctuated_word?: string;
        start?: number;
        end?: number;
        confidence?: number;
        speaker?: number;
      }>;
    }>;
  };
}

export function isDeepgramResultsMessage(
  data: unknown,
): data is DeepgramResultsMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    (data as DeepgramResultsMessage).type === "Results"
  );
}

export function isDeepgramUtteranceEndMessage(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    (data as { type?: string }).type === "UtteranceEnd"
  );
}

export function isDeepgramSpeechStartedMessage(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    (data as { type?: string }).type === "SpeechStarted"
  );
}

/** Exponential backoff delay for live-session reconnect attempts. */
export const DEEPGRAM_RECONNECT_MAX_ATTEMPTS = 5;
const DEEPGRAM_RECONNECT_BASE_MS = 1000;
const DEEPGRAM_RECONNECT_MAX_MS = 30_000;

export function deepgramReconnectDelayMs(attempt: number): number {
  const capped = Math.min(
    DEEPGRAM_RECONNECT_MAX_MS,
    DEEPGRAM_RECONNECT_BASE_MS * 2 ** attempt,
  );
  return capped + Math.floor(Math.random() * 500);
}
