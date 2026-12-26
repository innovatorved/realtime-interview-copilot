/** Shared STT helpers used across live system-audio transcription and Ask mic. */

import type { ResolvedSttConfig } from "@/lib/byok-local";
import { reportUsageTelemetry } from "@/lib/session-tracking";
import type { DeepgramResultsMessage } from "./deepgramLiveConnection";

export function extractDeepgramTranscript(
  data: DeepgramResultsMessage,
): string {
  const alternative = data.channel?.alternatives?.[0];
  if (!alternative) return "";
  const words = Array.isArray(alternative.words) ? alternative.words : [];
  if (words.length > 0) {
    return words
      .map((w) => w.punctuated_word ?? w.word)
      .join(" ")
      .trim();
  }
  return (alternative.transcript ?? "").trim();
}

export function stopMediaRecorderSafe(recorder: MediaRecorder | null): void {
  if (!recorder) return;
  try {
    if (recorder.state !== "inactive") {
      recorder.stop();
    }
  } catch {
    /* already stopped */
  }
}

export function stopMediaStreamSafe(stream: MediaStream | null): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  } catch {
    /* ignore */
  }
}

export function reportSttUsageTelemetry(params: {
  action: "stt_session" | "ask_mic";
  stt: ResolvedSttConfig;
  startedAtMs: number;
  status?: "ok" | "error" | "rate_limited";
  errorCode?: string | null;
  surface: "electron" | "web";
}): void {
  const durationMs = Math.max(0, Date.now() - params.startedAtMs);
  reportUsageTelemetry({
    action: params.action,
    provider: params.stt.provider,
    model: params.stt.model,
    host: params.stt.host || null,
    audioSeconds: Math.max(0, Math.round(durationMs / 1000)),
    durationMs,
    status: params.status ?? "ok",
    errorCode: params.errorCode ?? null,
    surface: params.surface,
  });
}
