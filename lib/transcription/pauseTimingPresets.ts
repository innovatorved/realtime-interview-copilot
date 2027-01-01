/**
 * Shared pause-timing preset registry for hands-free Auto-Answer and live STT streams.
 *
 * Keeps client audio silence monitoring, Deepgram endpointing/utterance_end_ms,
 * and OpenAI Realtime VAD/commit thresholds calibrated from one source of truth.
 */

export type PauseTimingPresetId = "fast" | "medium" | "quality";

export interface PauseTimingPresetConfig {
  id: PauseTimingPresetId;
  label: string;
  compactBadge: string;
  pauseHint: string;
  description: string;
  /** Client WebAudio silence hangover before emitting end-of-speech (ms). */
  silenceHangoverMs: number;
  /** Minimum gap between utteranceSeq bumps in TranscriptionContext (ms). */
  utteranceDebounceMs: number;
  /** Deepgram `endpointing` query parameter (ms). */
  deepgramEndpointingMs: number;
  /** Deepgram `utterance_end_ms` query parameter (ms, >= 1000 per Deepgram API). */
  deepgramUtteranceEndMs: number;
  /** OpenAI Realtime `server_vad` `silence_duration_ms`. */
  openaiSilenceDurationMs: number;
  /** OpenAI `gpt-live-transcribe` client-side RMS VAD silence chunks (~150ms/chunk). */
  openaiSilenceChunksToCommit: number;
}

export const DEFAULT_PAUSE_TIMING_PRESET: PauseTimingPresetId = "medium";

export const PAUSE_TIMING_STORAGE_KEY = "ric_pause_timing_preset";

export const PAUSE_TIMING_PRESET_MAP: Record<
  PauseTimingPresetId,
  PauseTimingPresetConfig
> = {
  fast: {
    id: "fast",
    label: "Fast",
    compactBadge: "0.5s",
    pauseHint: "0.5s pause",
    description: "Best for rapid follow-ups",
    silenceHangoverMs: 500,
    utteranceDebounceMs: 350,
    deepgramEndpointingMs: 250,
    deepgramUtteranceEndMs: 1000,
    openaiSilenceDurationMs: 250,
    openaiSilenceChunksToCommit: 2,
  },
  medium: {
    id: "medium",
    label: "Medium",
    compactBadge: "1.0s",
    pauseHint: "1.0s pause",
    description: "Balanced default",
    silenceHangoverMs: 900,
    utteranceDebounceMs: 650,
    deepgramEndpointingMs: 450,
    deepgramUtteranceEndMs: 1200,
    openaiSilenceDurationMs: 400,
    openaiSilenceChunksToCommit: 4,
  },
  quality: {
    id: "quality",
    label: "Quality",
    compactBadge: "1.8s",
    pauseHint: "1.8s pause",
    description: "Waits through thinking pauses",
    silenceHangoverMs: 1800,
    utteranceDebounceMs: 1100,
    deepgramEndpointingMs: 900,
    deepgramUtteranceEndMs: 1800,
    openaiSilenceDurationMs: 900,
    openaiSilenceChunksToCommit: 8,
  },
};

export const PAUSE_TIMING_PRESETS: readonly PauseTimingPresetConfig[] = [
  PAUSE_TIMING_PRESET_MAP.fast,
  PAUSE_TIMING_PRESET_MAP.medium,
  PAUSE_TIMING_PRESET_MAP.quality,
];

export function isPauseTimingPresetId(
  value: unknown,
): value is PauseTimingPresetId {
  return value === "fast" || value === "medium" || value === "quality";
}

export function normalizePauseTimingPreset(
  value: unknown,
): PauseTimingPresetId {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if (isPauseTimingPresetId(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_PAUSE_TIMING_PRESET;
}

export function getPauseTimingPreset(value: unknown): PauseTimingPresetConfig {
  return PAUSE_TIMING_PRESET_MAP[normalizePauseTimingPreset(value)];
}

export interface PauseTimingStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function getDefaultStorage(): PauseTimingStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadPauseTimingPreset(
  storage: PauseTimingStorageLike | null = getDefaultStorage(),
): PauseTimingPresetId {
  if (!storage) return DEFAULT_PAUSE_TIMING_PRESET;
  try {
    const raw = storage.getItem(PAUSE_TIMING_STORAGE_KEY);
    return normalizePauseTimingPreset(raw);
  } catch {
    return DEFAULT_PAUSE_TIMING_PRESET;
  }
}

export function savePauseTimingPreset(
  preset: PauseTimingPresetId,
  storage: PauseTimingStorageLike | null = getDefaultStorage(),
): PauseTimingPresetId {
  const normalized = normalizePauseTimingPreset(preset);
  if (!storage) return normalized;
  try {
    storage.setItem(PAUSE_TIMING_STORAGE_KEY, normalized);
  } catch {
    /* ignore storage quota / private mode errors */
  }
  return normalized;
}

/**
 * Computes the client-side grace hold (in ms) for an already-open Deepgram
 * WebSocket when the user switches to a more patient preset mid-session.
 *
 * Because Deepgram's `endpointing` and `utterance_end_ms` are query parameters
 * fixed at connection time, we keep the active socket open and delay firing
 * `onUtteranceEnd` by the extra pause delta until the next connection or
 * reconnect applies the new query string.
 */
export function computeDeepgramGraceHoldMs(
  connectedPreset: PauseTimingPresetId | null | undefined,
  activePreset: PauseTimingPresetId,
): number {
  if (!connectedPreset) return 0;
  const connected = getPauseTimingPreset(connectedPreset);
  const active = getPauseTimingPreset(activePreset);
  return Math.max(0, active.silenceHangoverMs - connected.silenceHangoverMs);
}
