/** Native WebSocket Deepgram live listen client for browser + Electron renderers.
 *
 *  Works uniformly against api.deepgram.com, EU Deepgram, self-hosted Deepgram,
 *  and reverse proxies via Deepgram's browser subprotocol auth (`["token", key]`). */

import { deepgramWssUrl } from "@/lib/byok-local";
import {
  getPauseTimingPreset,
  type PauseTimingPresetId,
} from "./pauseTimingPresets";
import { openSttSocket, type SttSocketHandle } from "./sttSocket";
import { appendDeepgramVocabularyParams } from "./sttVocabulary";

/** Minimal surface we use from the live WebSocket connection. */
export interface DeepgramLiveConnection {
  on: (event: string, callback: (...args: unknown[]) => void) => void;
  connect: () => DeepgramLiveConnection;
  sendMedia: (message: Blob) => void;
  sendCloseStream: () => void;
  close: () => void;
}

interface ByokListenOptions {
  baseUrl: string;
  token: string;
  model?: string;
  language?: string;
  /** System-audio uses diarize + multi-lang; Ask mic uses a simpler query. */
  pipeline?: "system" | "mic";
  /** Pause timing preset controlling endpointing & utterance_end_ms. */
  pauseTimingPreset?: PauseTimingPresetId;
  /** Normalized custom + auto-extracted vocabulary terms to boost. */
  vocabularyTerms?: string[];
}

function createDeferredWebSocketConnection(
  url: string,
  token: string,
): DeepgramLiveConnection {
  const handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
  let socket: SttSocketHandle | null = null;

  const emit = (event: string, ...args: unknown[]) => {
    for (const fn of handlers[event] ?? []) {
      fn(...args);
    }
  };

  return {
    on(event, callback) {
      if (!handlers[event]) handlers[event] = [];
      handlers[event].push(callback);
      return this;
    },
    connect() {
      if (socket) return this;
      socket = openSttSocket({
        provider: "deepgram",
        url,
        browserProtocols: ["token", token],
        onOpen: () => emit("open"),
        onClose: (ev) => emit("close", ev),
        onError: (err) => emit("error", err),
        onMessage: (raw) => {
          try {
            emit("message", JSON.parse(raw));
          } catch {
            /* ignore malformed frames */
          }
        },
      });
      return this;
    },
    sendMedia(message: Blob) {
      if (socket?.isOpen()) socket.sendBlob(message);
    },
    sendCloseStream() {
      if (socket?.isOpen()) {
        socket.sendText(JSON.stringify({ type: "CloseStream" }));
      }
    },
    close() {
      socket?.close();
    },
  };
}

export function buildByokQueryString(options: ByokListenOptions): string {
  const model = options.model?.trim() || "nova-3";
  const explicitLanguage = options.language?.trim();
  const language = explicitLanguage || "multi";
  if (options.pipeline === "mic") {
    const params = new URLSearchParams({
      model,
      interim_results: "true",
      smart_format: "true",
    });
    if (explicitLanguage) {
      params.set("language", explicitLanguage);
    }
    appendDeepgramVocabularyParams(params, model, options.vocabularyTerms);
    return params.toString();
  }
  const preset = getPauseTimingPreset(options.pauseTimingPreset);
  const params = new URLSearchParams({
    model,
    diarize: "true",
    language,
    smart_format: "true",
    interim_results: "true",
    endpointing: String(preset.deepgramEndpointingMs),
    vad_events: "true",
    utterance_end_ms: String(preset.deepgramUtteranceEndMs),
  });
  appendDeepgramVocabularyParams(params, model, options.vocabularyTerms);
  return params.toString();
}

/** Open a live listen connection using BYOK credentials (US, EU, or custom host). */
export async function connectDeepgramLiveFromByok(
  cfg: ByokListenOptions,
): Promise<DeepgramLiveConnection> {
  const qs = buildByokQueryString(cfg);
  const url = deepgramWssUrl(cfg.baseUrl, qs);
  return createDeferredWebSocketConnection(url, cfg.token);
}

export function startDeepgramLiveConnection(
  conn: DeepgramLiveConnection,
): void {
  conn.connect();
}

export function closeDeepgramLive(conn: DeepgramLiveConnection): void {
  try {
    conn.sendCloseStream();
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
