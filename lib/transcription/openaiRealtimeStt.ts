/**
 * OpenAI Speech-to-Text client:
 *  - Primary (`api.openai.com`): Realtime Transcription WebSocket (24kHz PCM16)
 *  - Fallback (`host !== "api.openai.com"`): multipart `/audio/transcriptions`
 */

import { scrubSecrets } from "@/lib/api-errors";
import { joinUrl } from "@/lib/byok-local";

export interface OpenAiRealtimeSttOptions {
  token: string;
  model: string;
  language?: string;
  onOpen?: () => void;
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onSpeechStarted?: () => void;
  onSpeechStopped?: () => void;
  onError: (err: Error) => void;
  onClose: () => void;
}

export interface OpenAiRealtimeSttHandle {
  appendAudio: (base64Pcm: string) => void;
  commitBuffer: () => void;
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
    onOpen,
    onInterim,
    onFinal,
    onSpeechStarted,
    onSpeechStopped,
    onError,
    onClose,
  } = options;

  const ws = new WebSocket(OPENAI_REALTIME_STT_URL, [
    "realtime",
    `openai-insecure-api-key.${token}`,
  ]);

  const interimByItem = new Map<string, string>();
  let closed = false;

  ws.addEventListener("open", () => {
    if (closed) return;
    try {
      ws.send(
        JSON.stringify({
          type: "session.update",
          session: {
            type: "transcription",
            audio: {
              input: {
                format: {
                  type: "audio/pcm",
                  rate: 24000,
                },
                transcription: {
                  model,
                  ...(language ? { language } : {}),
                },
                turn_detection: {
                  type: "server_vad",
                  threshold: 0.5,
                  prefix_padding_ms: 300,
                  silence_duration_ms: 400,
                },
              },
            },
          },
        }),
      );
      onOpen?.();
    } catch (err) {
      onError(
        new Error(
          scrubSecrets(
            err instanceof Error ? err.message : "Failed to initialize STT session",
          ),
        ),
      );
    }
  });

  ws.addEventListener("message", (ev) => {
    if (closed || typeof ev.data !== "string") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(ev.data) as Record<string, unknown>;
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
      const errObj =
        msg.error && typeof msg.error === "object"
          ? (msg.error as { message?: string; code?: string })
          : null;
      const raw =
        errObj?.message || `OpenAI Realtime STT error (${type || "unknown"})`;
      onError(new Error(scrubSecrets(raw)));
    }
  });

  ws.addEventListener("error", () => {
    if (closed) return;
    onError(new Error("OpenAI Realtime WebSocket connection failed."));
  });

  ws.addEventListener("close", () => {
    if (closed) return;
    closed = true;
    onClose();
  });

  return {
    appendAudio(base64Pcm: string) {
      if (!closed && ws.readyState === WebSocket.OPEN && base64Pcm) {
        ws.send(
          JSON.stringify({
            type: "input_audio_buffer.append",
            audio: base64Pcm,
          }),
        );
      }
    },
    commitBuffer() {
      if (!closed && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    },
  };
}

export interface TranscribeAudioBlobArgs {
  baseUrl: string;
  apiKey: string;
  model: string;
  language?: string;
  blob: Blob;
  filename?: string;
  signal?: AbortSignal;
}

export async function transcribeAudioBlob({
  baseUrl,
  apiKey,
  model,
  language,
  blob,
  filename = "audio.webm",
  signal,
}: TranscribeAudioBlobArgs): Promise<string> {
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
      model,
      language,
      audioBytes: new Uint8Array(buf),
      mimeType: blob.type || "audio/webm",
      fileName: filename,
    });
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    return typeof res.text === "string" ? res.text.trim() : "";
  }

  const url = joinUrl(baseUrl, "/audio/transcriptions");
  const form = new FormData();
  form.append("file", blob, filename);
  form.append("model", model);
  if (language?.trim()) {
    form.append("language", language.trim());
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: form,
    signal,
  });

  if (!res.ok) {
    let detail = "";
    try {
      detail = await res.text();
    } catch {
      /* ignore */
    }
    const clean = scrubSecrets(detail).trim().slice(0, 180);
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Transcription API rejected your key (HTTP ${res.status}). Check Settings.`,
      );
    }
    throw new Error(
      clean
        ? `Transcription error (HTTP ${res.status}): ${clean}`
        : `Transcription error (HTTP ${res.status}).`,
    );
  }

  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const data = (await res.json()) as { text?: string };
    return typeof data.text === "string" ? data.text.trim() : "";
  }
  const text = await res.text();
  return text.trim();
}

export interface SlicedAudioTranscriptionOptions {
  stream: MediaStream;
  baseUrl: string;
  apiKey: string;
  model: string;
  language?: string;
  sliceMs?: number;
  onTranscript: (text: string) => void;
  onError: (err: Error) => void;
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
    sliceMs = 4_000,
    onTranscript,
    onError,
  } = options;

  let stopped = false;
  let activeRecorder: MediaRecorder | null = null;
  let sliceTimer: ReturnType<typeof setTimeout> | null = null;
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

  try {
    const AudioCtxCtor =
      typeof window !== "undefined"
        ? (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext)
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

  const mimeType =
    typeof MediaRecorder !== "undefined" &&
    MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";

  const queueUpload = (blob: Blob) => {
    if (stopped || blob.size === 0) return;
    uploadChain = uploadChain
      .then(async () => {
        if (stopped) return;
        const text = await transcribeAudioBlob({
          baseUrl,
          apiKey,
          model,
          language,
          blob,
          signal: abortController.signal,
        });
        if (!stopped && text) {
          onTranscript(text);
        }
      })
      .catch((err) => {
        if (stopped) return;
        if (err instanceof Error && err.name === "AbortError") return;
        onError(
          err instanceof Error
            ? new Error(scrubSecrets(err.message))
            : new Error("Audio transcription failed."),
        );
      });
  };

  const startNextSlice = () => {
    if (stopped) return;
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = MediaRecorder.isTypeSupported(mimeType)
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
    } catch (err) {
      onError(
        new Error(
          scrubSecrets(
            err instanceof Error
              ? err.message
              : "Could not start MediaRecorder for audio slices.",
          ),
        ),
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

      if (!stopped) {
        startNextSlice();
      }
      if (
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
    recorder.start();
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
    stop() {
      if (stopped) return;
      stopped = true;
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
    },
  };
}
