/**
 * OpenAI Speech-to-Text client:
 *  - Primary (`api.openai.com`): Realtime Transcription WebSocket (24kHz PCM16)
 *  - Fallback (`host !== "api.openai.com"`): multipart `/audio/transcriptions`
 */

import { scrubSecrets } from "@/lib/api-errors";
import { safeHost } from "@/lib/byok-local";
import { transcribeOpenAiAudio } from "@/lib/byok-shared";
import {
  DEEPGRAM_RECONNECT_MAX_ATTEMPTS,
  deepgramReconnectDelayMs,
} from "./deepgramLiveConnection";
import {
  getPauseTimingPreset,
  type PauseTimingPresetId,
} from "./pauseTimingPresets";
import { openSttSocket } from "./sttSocket";

function isLiveTranscribeModel(model: string): boolean {
  const m = model.trim().toLowerCase();
  return m === "gpt-live-transcribe" || m.startsWith("gpt-live-transcribe-");
}

function isBatchOnlyOpenAiSttModel(model: string): boolean {
  const m = model.trim().toLowerCase();
  return m === "gpt-transcribe" || m.startsWith("gpt-transcribe-");
}

export function shouldUseOpenAiRealtimeStt(stt: {
  provider: string;
  isOfficialOpenAi?: boolean;
  model: string;
}): boolean {
  return (
    stt.provider === "openai" &&
    Boolean(stt.isOfficialOpenAi) &&
    !isBatchOnlyOpenAiSttModel(stt.model)
  );
}

interface OpenAiRealtimeSttOptions {
  token: string;
  model: string;
  language?: string;
  /** Pause timing preset controlling server_vad silence_duration_ms and RMS commit chunks. */
  pauseTimingPreset?: PauseTimingPresetId;
  prompt?: string;
  /**
   * When true and using `gpt-live-transcribe` (which requires `turn_detection: null`),
   * run lightweight client-side RMS VAD and auto-commit on silence pauses.
   */
  autoCommitOnSilence?: boolean;
  onOpen?: () => void;
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onSpeechStarted?: () => void;
  onSpeechStopped?: () => void;
  onError: (err: Error) => void;
  onClose: () => void;
}

export interface OpenAiRealtimeSttHandle {
  appendAudio: (base64Pcm: string, rms?: number) => void;
  commitBuffer: () => void;
  updatePauseTimingPreset: (preset: PauseTimingPresetId) => void;
  close: () => void;
}

const OPENAI_REALTIME_STT_URL =
  "wss://api.openai.com/v1/realtime?intent=transcription";

export function startOpenAiRealtimeStt(
  options: OpenAiRealtimeSttOptions,
): OpenAiRealtimeSttHandle {
  const {
    token,
    model,
    language,
    pauseTimingPreset,
    prompt,
    autoCommitOnSilence = false,
    onOpen,
    onInterim,
    onFinal,
    onSpeechStarted,
    onSpeechStopped,
    onError,
    onClose,
  } = options;
  const trimmedPrompt =
    typeof prompt === "string"
      ? prompt
          .replace(/[\x00-\x1f\x7f]+/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 500)
      : "";

  const isLiveTranscribe = isLiveTranscribeModel(model);
  const interimByItem = new Map<string, string>();
  let closed = false;
  let activePreset = getPauseTimingPreset(pauseTimingPreset);

  // Client-side RMS VAD state for `gpt-live-transcribe`, which does not support
  // `server_vad` / `semantic_vad` and requires explicit `input_audio_buffer.commit`.
  const SPEECH_RMS = 0.012;
  let silenceChunksToCommit = activePreset.openaiSilenceChunksToCommit;
  const MAX_SPEECH_CHUNKS = 80; // ~12 s max utterance before forced commit
  let speechActive = false;
  let speechChunks = 0;
  let silenceChunks = 0;

  const buildSessionUpdatePayload = () => {
    const languages = language
      ? language
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const inputConfig = isLiveTranscribe
      ? {
          format: {
            type: "audio/pcm",
            rate: 24000,
          },
          transcription: {
            model,
            delay: "low",
            ...(languages.length > 0 ? { languages } : {}),
            ...(cleanPrompt ? { prompt: cleanPrompt } : {}),
          },
          turn_detection: null,
        }
      : {
          format: {
            type: "audio/pcm",
            rate: 24000,
          },
          transcription: {
            model,
            ...(language ? { language } : {}),
            ...(cleanPrompt ? { prompt: cleanPrompt } : {}),
          },
          turn_detection: {
            type: "server_vad",
            threshold: 0.5,
            prefix_padding_ms: 300,
            silence_duration_ms: activePreset.openaiSilenceDurationMs,
          },
        };
    return JSON.stringify({
      type: "session.update",
      session: {
        type: "transcription",
        audio: {
          input: inputConfig,
        },
      },
    });
  };

  const socket = openSttSocket({
    provider: "openai-realtime",
    url: OPENAI_REALTIME_STT_URL,
    browserProtocols: ["realtime", `openai-insecure-api-key.${token}`],
    onOpen() {
      if (closed) return;
      try {
        socket.sendText(buildSessionUpdatePayload());
        onOpen?.();
      } catch (err) {
        onError(
          new Error(
            scrubSecrets(
              err instanceof Error
                ? err.message
                : "Failed to initialize STT session",
            ),
          ),
        );
      }
    },
    onMessage(rawData) {
      if (closed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === "string" ? msg.type : "";
      if (type === "input_audio_buffer.speech_started") {
        onSpeechStarted?.();
        return;
      }

      if (type === "input_audio_buffer.speech_stopped") {
        onSpeechStopped?.();
        return;
      }

      if (type === "conversation.item.input_audio_transcription.delta") {
        const itemId =
          typeof msg.item_id === "string" ? msg.item_id : "__default__";
        const delta = typeof msg.delta === "string" ? msg.delta : "";
        if (!delta) return;
        const next = (interimByItem.get(itemId) ?? "") + delta;
        interimByItem.set(itemId, next);
        // Cap stale items in case the server drops a completed/failed event.
        if (interimByItem.size > 16) {
          const oldestKey = interimByItem.keys().next().value;
          if (oldestKey !== undefined) interimByItem.delete(oldestKey);
        }
        const combined = Array.from(interimByItem.values())
          .map((s) => s.trim())
          .filter(Boolean)
          .join(" ")
          .trim();
        if (combined) {
          onInterim(combined);
        }
        return;
      }

      if (type === "conversation.item.input_audio_transcription.completed") {
        const itemId =
          typeof msg.item_id === "string" ? msg.item_id : "__default__";
        interimByItem.delete(itemId);
        const transcript =
          typeof msg.transcript === "string" ? msg.transcript.trim() : "";
        if (transcript) {
          onFinal(transcript);
        }
        return;
      }

      if (
        type === "conversation.item.input_audio_transcription.failed" ||
        type === "error"
      ) {
        if (type === "conversation.item.input_audio_transcription.failed") {
          const itemId =
            typeof msg.item_id === "string" ? msg.item_id : "__default__";
          interimByItem.delete(itemId);
        }
        const errObj =
          msg.error && typeof msg.error === "object"
            ? (msg.error as { message?: string; code?: string })
            : null;
        if (errObj?.code === "input_audio_buffer_commit_empty") {
          return;
        }
        const raw =
          errObj?.message || `OpenAI Realtime STT error (${type || "unknown"})`;
        onError(new Error(scrubSecrets(raw)));
      }
    },
    onError(err) {
      if (closed) return;
      onError(err);
    },
    onClose() {
      if (closed) return;
      closed = true;
      onClose();
    },
  });

  const commitBuffer = () => {
    speechActive = false;
    speechChunks = 0;
    silenceChunks = 0;
    if (!closed && socket.isOpen()) {
      socket.sendText(JSON.stringify({ type: "input_audio_buffer.commit" }));
    }
  };

  return {
    appendAudio(base64Pcm: string, rms?: number) {
      if (closed || !socket.isOpen() || !base64Pcm) return;
      socket.sendText(
        JSON.stringify({
          type: "input_audio_buffer.append",
          audio: base64Pcm,
        }),
      );
      if (isLiveTranscribe && autoCommitOnSilence && typeof rms === "number") {
        if (rms >= SPEECH_RMS) {
          if (!speechActive) {
            speechActive = true;
            onSpeechStarted?.();
          }
          silenceChunks = 0;
          speechChunks++;
          if (speechChunks >= MAX_SPEECH_CHUNKS) {
            commitBuffer();
            onSpeechStopped?.();
          }
        } else if (speechActive) {
          silenceChunks++;
          if (silenceChunks >= silenceChunksToCommit) {
            commitBuffer();
            onSpeechStopped?.();
          }
        }
      }
    },
    commitBuffer,
    updatePauseTimingPreset(nextPreset: PauseTimingPresetId) {
      const resolved = getPauseTimingPreset(nextPreset);
      if (resolved.id === activePreset.id) return;
      activePreset = resolved;
      silenceChunksToCommit = resolved.openaiSilenceChunksToCommit;
      if (!isLiveTranscribe && !closed && socket.isOpen()) {
        try {
          socket.sendText(buildSessionUpdatePayload());
        } catch {
          /* ignore transient send error on closing socket */
        }
      }
    },
    close() {
      if (closed) return;
      closed = true;
      socket.close();
    },
  };
}

interface TranscribeAudioBlobArgs {
  baseUrl: string;
  apiKey: string;
  model: string;
  language?: string;
  prompt?: string;
  blob: Blob;
  filename?: string;
  signal?: AbortSignal;
}

export async function transcribeAudioBlob({
  baseUrl,
  apiKey,
  model,
  language,
  prompt,
  blob,
  filename = "audio.webm",
  signal,
}: TranscribeAudioBlobArgs): Promise<string> {
  // Defensive fallback: `gpt-live-transcribe` is Realtime WS-only; if it ever hits
  // OpenAI's REST `/audio/transcriptions` endpoint, map to the batch sibling `gpt-transcribe`.
  const effectiveModel =
    safeHost(baseUrl) === "api.openai.com" && isLiveTranscribeModel(model)
      ? "gpt-transcribe"
      : model;
  const trimmedPrompt =
    typeof prompt === "string"
      ? prompt
          .replace(/[\x00-\x1f\x7f]+/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 500)
      : "";

  if (
    typeof window !== "undefined" &&
    typeof window.electronAPI?.byok?.transcribeAudio === "function"
  ) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const buf = await blob.arrayBuffer();
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const res = await window.electronAPI.byok.transcribeAudio({
      baseUrl,
      apiKey,
      model: effectiveModel,
      language,
      ...(trimmedPrompt ? { prompt: trimmedPrompt } : {}),
      audioBytes: new Uint8Array(buf),
      mimeType: blob.type || "audio/webm",
      fileName: filename,
    });
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    return typeof res.text === "string" ? res.text.trim() : "";
  }

  return transcribeOpenAiAudio({
    baseUrl,
    apiKey,
    model: effectiveModel,
    language,
    ...(trimmedPrompt ? { prompt: trimmedPrompt } : {}),
    blob,
    fileName: filename,
    signal,
  });
}

export type SlicedSttErrorKind = "fatal" | "transient";

export interface SlicedSttErrorClassification {
  kind: SlicedSttErrorKind;
  status?: number;
  reason: string;
}

export interface SlicedAudioErrorMeta {
  kind: SlicedSttErrorKind;
  fatal: boolean;
  exhausted: boolean;
  status?: number;
  consecutiveFailures: number;
  maxFailures: number;
  retryDelayMs?: number;
}

function extractHttpStatus(err: unknown, message: string): number | undefined {
  if (err && typeof err === "object") {
    const candidate =
      (err as { status?: unknown; statusCode?: unknown }).status ??
      (err as { statusCode?: unknown }).statusCode;
    if (
      typeof candidate === "number" &&
      Number.isInteger(candidate) &&
      candidate >= 100 &&
      candidate <= 599
    ) {
      return candidate;
    }
  }
  const statusMatch = message.match(/\bHTTP\s*(\d{3})\b|status:\s*(\d{3})/i);
  if (statusMatch) {
    const parsed = Number.parseInt(statusMatch[1] ?? statusMatch[2], 10);
    if (Number.isInteger(parsed) && parsed >= 100 && parsed <= 599) {
      return parsed;
    }
  }
  return undefined;
}

/**
 * Classify sliced STT upload / recorder errors into fatal (stop immediately)
 * vs transient (apply exponential backoff up to the consecutive failure cap).
 * Handles both structured `status` fields from browser `fetch` and `(HTTP <n>)`
 * messages serialized across Electron IPC.
 */
export function classifySlicedSttError(
  err: unknown,
): SlicedSttErrorClassification {
  const name = err instanceof Error ? err.name : "";
  const message =
    err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const status = extractHttpStatus(err, message);

  if (status === 401 || status === 403 || status === 404) {
    return {
      kind: "fatal",
      status,
      reason: status === 404 ? "http_404" : "auth_error",
    };
  }

  if (
    status === 429 ||
    status === 408 ||
    (status !== undefined && status >= 500 && status < 600)
  ) {
    return {
      kind: "transient",
      status,
      reason:
        status === 429
          ? "rate_limited"
          : status === 408
            ? "timeout"
            : "http_5xx",
    };
  }

  const combined = `${name} ${message}`;
  if (/MediaRecorder/i.test(combined)) {
    return { kind: "fatal", status, reason: "media_recorder" };
  }

  if (
    /not configured|configure your|invalid\s+(?:api\s+key|base\s*url|url|config|configuration|endpoint|model)|missing\s+(?:api\s+key|config|configuration)|api\s+key\s+(?:is\s+)?(?:missing|required|invalid)|rejected your key|unsupported\s+model/i.test(
      message,
    )
  ) {
    return { kind: "fatal", status, reason: "invalid_config" };
  }

  if (/timed?\s*out|timeout|ETIMEDOUT/i.test(combined)) {
    return { kind: "transient", status, reason: "timeout" };
  }

  if (
    /Failed to fetch|NetworkError|net::|ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|fetch failed|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|socket hang up/i.test(
      combined,
    )
  ) {
    return { kind: "transient", status, reason: "network_error" };
  }

  return {
    kind: "transient",
    status,
    reason: status ? `http_${status}` : "unknown_transient",
  };
}

interface SlicedAudioTranscriptionOptions {
  stream: MediaStream;
  baseUrl: string;
  apiKey: string;
  model: string;
  language?: string;
  prompt?: string;
  sliceMs?: number;
  maxConsecutiveFailures?: number;
  retryDelayMs?: (attempt: number) => number;
  /** Optional shared-analyser RMS reader; skips creating an internal AudioContext and 100ms timer when provided. */
  getChannelRms?: () => number | null;
  onTranscript: (text: string) => void;
  onError: (err: Error, meta?: SlicedAudioErrorMeta) => void;
  onStateChange?: (state: "live" | "reconnecting") => void;
}

export interface SlicedAudioTranscriptionHandle {
  stop: () => void;
}

/**
 * Record standalone ~4s WebM segments (each with its own container header)
 * and upload sequentially to `/audio/transcriptions` for OpenAI-compatible
 * STT servers that do not support the Realtime WebSocket API.
 */
export function startSlicedAudioTranscription(
  options: SlicedAudioTranscriptionOptions,
): SlicedAudioTranscriptionHandle {
  const {
    stream,
    baseUrl,
    apiKey,
    model,
    language,
    prompt,
    sliceMs = 4_000,
    maxConsecutiveFailures = DEEPGRAM_RECONNECT_MAX_ATTEMPTS,
    retryDelayMs = deepgramReconnectDelayMs,
    getChannelRms,
    onTranscript,
    onError,
    onStateChange,
  } = options;

  let stopped = false;
  let activeRecorder: MediaRecorder | null = null;
  let sliceTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffTimer: ReturnType<typeof setTimeout> | null = null;
  let inBackoff = false;
  let consecutiveFailures = 0;
  let transportState: "live" | "reconnecting" = "live";
  const abortController = new AbortController();
  let uploadChain: Promise<void> = Promise.resolve();

  // Lightweight RMS silence gate per 4s slice to suppress Whisper hallucinations
  // and avoid uploading pure silence.
  let audioCtx: AudioContext | null = null;
  let audioSource: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let rmsTimer: ReturnType<typeof setInterval> | null = null;
  let audioMonitorAvailable = false;
  let peakRmsSinceLastSlice = 0;
  const SILENCE_RMS_THRESHOLD = 0.012;

  if (!getChannelRms) {
    try {
      const AudioCtxCtor =
        typeof window !== "undefined"
          ? window.AudioContext
          : undefined;
      if (AudioCtxCtor) {
        audioCtx = new AudioCtxCtor();
        if (audioCtx.state === "suspended") {
          audioCtx.resume().catch(() => {
            /* best-effort */
          });
        }
        audioSource = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        audioSource.connect(analyser);
        const pcmBuf = new Uint8Array(analyser.fftSize);
        audioMonitorAvailable = true;
        rmsTimer = setInterval(() => {
          if (!analyser || stopped) return;
          analyser.getByteTimeDomainData(pcmBuf);
          let sumSq = 0;
          for (let i = 0; i < pcmBuf.length; i++) {
            const v = (pcmBuf[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / pcmBuf.length);
          if (rms > peakRmsSinceLastSlice) {
            peakRmsSinceLastSlice = rms;
          }
        }, 100);
      }
    } catch {
      audioMonitorAvailable = false;
    }
  }

  const mimeType =
    typeof MediaRecorder !== "undefined" &&
    MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";

  const MAX_PENDING_UPLOADS = 3;
  let pendingUploads = 0;

  const createAnnotatedError = (message: string, status?: number): Error => {
    const err = new Error(message) as Error & { status?: number };
    if (status !== undefined) {
      err.status = status;
    }
    return err;
  };

  const pauseForBackoff = (delayMs: number) => {
    inBackoff = true;
    if (sliceTimer !== null) {
      clearTimeout(sliceTimer);
      sliceTimer = null;
    }
    if (activeRecorder && activeRecorder.state !== "inactive") {
      try {
        activeRecorder.stop();
      } catch {
        /* ignore */
      }
    }
    activeRecorder = null;
    if (backoffTimer !== null) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }
    backoffTimer = setTimeout(() => {
      backoffTimer = null;
      if (stopped) return;
      inBackoff = false;
      startNextSlice();
    }, delayMs);
  };

  const queueUpload = (blob: Blob) => {
    if (
      stopped ||
      inBackoff ||
      blob.size === 0 ||
      pendingUploads >= MAX_PENDING_UPLOADS
    ) {
      return;
    }
    pendingUploads++;
    uploadChain = uploadChain
      .then(async () => {
        if (stopped || inBackoff) return;
        const text = await transcribeAudioBlob({
          baseUrl,
          apiKey,
          model,
          language,
          prompt,
          blob,
          signal: abortController.signal,
        });
        if (stopped) return;
        consecutiveFailures = 0;
        if (transportState !== "live") {
          transportState = "live";
          onStateChange?.("live");
        }
        if (text) {
          onTranscript(text);
        }
      })
      .catch((err) => {
        if (stopped) return;
        if (err instanceof Error && err.name === "AbortError") return;
        const classification = classifySlicedSttError(err);
        const scrubbedMsg =
          err instanceof Error
            ? scrubSecrets(err.message)
            : "Audio transcription failed.";

        if (classification.kind === "fatal") {
          stopAll();
          onError(createAnnotatedError(scrubbedMsg, classification.status), {
            kind: "fatal",
            fatal: true,
            exhausted: false,
            status: classification.status,
            consecutiveFailures,
            maxFailures: maxConsecutiveFailures,
          });
          return;
        }

        consecutiveFailures += 1;
        if (consecutiveFailures >= maxConsecutiveFailures) {
          stopAll();
          const recoveryMsg = `Transcription stopped after ${maxConsecutiveFailures} failed attempts (${scrubbedMsg}). Please check your connection or settings and start recording again.`;
          onError(createAnnotatedError(recoveryMsg, classification.status), {
            kind: "transient",
            fatal: false,
            exhausted: true,
            status: classification.status,
            consecutiveFailures,
            maxFailures: maxConsecutiveFailures,
          });
          return;
        }

        const delay = retryDelayMs(consecutiveFailures - 1);
        pauseForBackoff(delay);
        if (transportState !== "reconnecting") {
          transportState = "reconnecting";
          onStateChange?.("reconnecting");
        }
        onError(createAnnotatedError(scrubbedMsg, classification.status), {
          kind: "transient",
          fatal: false,
          exhausted: false,
          status: classification.status,
          consecutiveFailures,
          maxFailures: maxConsecutiveFailures,
          retryDelayMs: delay,
        });
      })
      .finally(() => {
        pendingUploads = Math.max(0, pendingUploads - 1);
      });
  };

  const stopAll = () => {
    if (stopped) return;
    stopped = true;
    inBackoff = false;
    if (backoffTimer !== null) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }
    if (sliceTimer !== null) {
      clearTimeout(sliceTimer);
      sliceTimer = null;
    }
    if (rmsTimer !== null) {
      clearInterval(rmsTimer);
      rmsTimer = null;
    }
    try {
      audioSource?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      analyser?.disconnect();
    } catch {
      /* ignore */
    }
    analyser = null;
    if (audioCtx) {
      audioCtx.close().catch(() => {
        /* ignore */
      });
      audioCtx = null;
    }
    abortController.abort();
    if (activeRecorder && activeRecorder.state !== "inactive") {
      try {
        activeRecorder.stop();
      } catch {
        /* ignore */
      }
    }
    activeRecorder = null;
  };

  const startNextSlice = () => {
    if (stopped || inBackoff) return;
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = MediaRecorder.isTypeSupported(mimeType)
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
    } catch (err) {
      stopAll();
      onError(
        new Error(
          scrubSecrets(
            err instanceof Error
              ? err.message
              : "Could not start MediaRecorder for audio slices.",
          ),
        ),
        {
          kind: "fatal",
          fatal: true,
          exhausted: false,
          consecutiveFailures,
          maxFailures: maxConsecutiveFailures,
        },
      );
      return;
    }

    activeRecorder = recorder;
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onstop = () => {
      if (activeRecorder === recorder) {
        activeRecorder = null;
      }
      const peakRms = peakRmsSinceLastSlice;
      peakRmsSinceLastSlice = 0;

      if (stopped || inBackoff) {
        return;
      }
      startNextSlice();
      if (getChannelRms) {
        const externalRms = getChannelRms();
        if (
          externalRms !== null &&
          Number.isFinite(externalRms) &&
          externalRms < SILENCE_RMS_THRESHOLD
        ) {
          return;
        }
      } else if (
        audioMonitorAvailable &&
        audioCtx?.state === "running" &&
        peakRms < SILENCE_RMS_THRESHOLD
      ) {
        return;
      }
      if (chunks.length > 0) {
        const blob = new Blob(chunks, {
          type: recorder.mimeType || mimeType,
        });
        queueUpload(blob);
      }
    };
    try {
      recorder.start();
    } catch (err) {
      stopAll();
      onError(
        new Error(
          scrubSecrets(
            err instanceof Error
              ? err.message
              : "Could not start MediaRecorder for audio slices.",
          ),
        ),
        {
          kind: "fatal",
          fatal: true,
          exhausted: false,
          consecutiveFailures,
          maxFailures: maxConsecutiveFailures,
        },
      );
      return;
    }
    sliceTimer = setTimeout(() => {
      sliceTimer = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          /* ignore */
        }
      }
    }, sliceMs);
  };

  startNextSlice();

  return {
    stop: stopAll,
  };
}
