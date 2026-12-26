/** Plain-TS live transcription session for the system-audio interview pipeline (BYOK).
 *
 *  Supports both OpenAI Speech-to-Text (Realtime WebSocket for api.openai.com,
 *  ~4s WebM `/audio/transcriptions` slices for compatible servers) and Deepgram
 *  BYOK WebSocket, with VAD utterance signals, exponential reconnect backoff,
 *  and zero continuous heartbeats. */

import { tryStartMediaRecorder } from "@/hooks/mic/mimePicker";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { classifyErrorCode, scrubSecrets } from "@/lib/api-errors";
import {
  clearByokCache,
  getByok,
  resolveSttConfig,
  type ResolvedSttConfig,
} from "@/lib/byok-local";
import {
  closeDeepgramLive,
  connectDeepgramLiveFromByok,
  deepgramReconnectDelayMs,
  DEEPGRAM_RECONNECT_MAX_ATTEMPTS,
  isDeepgramResultsMessage,
  isDeepgramSpeechStartedMessage,
  isDeepgramUtteranceEndMessage,
  startDeepgramLiveConnection,
  type DeepgramLiveConnection,
} from "@/lib/transcription/deepgramLiveConnection";
import {
  startOpenAiAudioPcm,
  type OpenAiAudioPcmHandle,
} from "@/lib/transcription/openaiAudioPcm";
import {
  shouldUseOpenAiRealtimeStt,
  startOpenAiRealtimeStt,
  startSlicedAudioTranscription,
  type OpenAiRealtimeSttHandle,
  type SlicedAudioTranscriptionHandle,
} from "@/lib/transcription/openaiRealtimeStt";
import {
  extractDeepgramTranscript,
  reportSttUsageTelemetry,
  stopMediaRecorderSafe,
  stopMediaStreamSafe,
} from "@/lib/transcription/sttHelpers";
import type { TranscriptionSegment, TranscriptionWord } from "@/lib/types";

export type SessionState =
  | "idle"
  | "fetching-key"
  | "connecting"
  | "live"
  | "reconnecting";

interface DeepgramWord {
  word: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  confidence?: number;
  speaker?: number;
}

export interface DeepgramSessionCallbacks {
  isElectron: boolean;
  initialText?: string;
  nextSegmentId: () => string;
  onState: (state: SessionState) => void;
  onError: (message: string) => void;
  onTranscribedText: (updater: (prev: string) => string) => void;
  onSegment: (segment: TranscriptionSegment) => void;
  onSpeechActivity?: (speaking: boolean) => void;
  onUtteranceEnd?: () => void;
  onMediaStream?: (stream: MediaStream | null) => void;
}

export interface DeepgramSessionHandle {
  stop: () => void;
  resetText: () => void;
}

/** Start a BYOK live transcription session (OpenAI STT or Deepgram). */
export async function startDeepgramSession(
  callbacks: DeepgramSessionCallbacks,
): Promise<DeepgramSessionHandle> {
  const {
    isElectron,
    initialText = "",
    nextSegmentId,
    onState,
    onError,
    onTranscribedText,
    onSegment,
    onSpeechActivity,
    onUtteranceEnd,
    onMediaStream,
  } = callbacks;

  let deepgramConn: DeepgramLiveConnection | null = null;
  let openAiRt: OpenAiRealtimeSttHandle | null = null;
  let openAiPcm: OpenAiAudioPcmHandle | null = null;
  let slicedStt: SlicedAudioTranscriptionHandle | null = null;
  let mediaRecorder: MediaRecorder | null = null;
  let mediaStream: MediaStream | null = null;

  let stale = false;
  let currentState: SessionState = "idle";
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let recordingStarted = false;
  let recordingStartedAtMs: number | null = null;
  let telemetryReported = false;

  let activeStt: ResolvedSttConfig | null = null;
  let finalizedText = initialText.trim();
  let currentInterimId: string | null = null;

  function setState(s: SessionState) {
    currentState = s;
    onState(s);
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function reportSessionTelemetry(
    status: "ok" | "error" | "rate_limited" = "ok",
    errorCode: string | null = null,
  ) {
    if (telemetryReported || !activeStt || recordingStartedAtMs === null) {
      return;
    }
    telemetryReported = true;
    reportSttUsageTelemetry({
      action: "stt_session",
      stt: activeStt,
      startedAtMs: recordingStartedAtMs,
      status,
      errorCode,
      surface: isElectron ? "electron" : "web",
    });
  }

  function teardownTransport() {
    stopMediaRecorderSafe(mediaRecorder);
    mediaRecorder = null;
    if (openAiPcm) {
      openAiPcm.stop();
      openAiPcm = null;
    }
    if (openAiRt) {
      openAiRt.close();
      openAiRt = null;
    }
    if (slicedStt) {
      slicedStt.stop();
      slicedStt = null;
    }
    if (deepgramConn) {
      closeDeepgramLive(deepgramConn);
      deepgramConn = null;
    }
  }

  function teardownMediaStream() {
    onMediaStream?.(null);
    onSpeechActivity?.(false);
    stopMediaStreamSafe(mediaStream);
    mediaStream = null;
    recordingStarted = false;
  }

  function teardown(
    telemetryStatus: "ok" | "error" | "rate_limited" = "ok",
    errorCode: string | null = null,
  ) {
    clearReconnectTimer();
    reportSessionTelemetry(telemetryStatus, errorCode);
    teardownTransport();
    teardownMediaStream();
    setState("idle");
  }

  function stop() {
    stale = true;
    teardown("ok", null);
  }

  const handle: DeepgramSessionHandle = {
    stop,
    resetText() {
      finalizedText = "";
      currentInterimId = null;
    },
  };

  function markRecordingStarted(provider: "openai" | "deepgram") {
    if (recordingStarted) return;
    recordingStarted = true;
    if (recordingStartedAtMs === null) {
      recordingStartedAtMs = Date.now();
    }
    trackAnalyticsEvent("recording_started", {
      platform: isElectron ? "electron" : "browser",
      capture_mode: "system_audio_loopback",
      stt_provider: provider,
    });
  }

  function emitInterimText(caption: string) {
    const trimmed = caption.trim();
    if (!trimmed) return;
    const segmentId = (currentInterimId ??= nextSegmentId());
    const combined = finalizedText ? `${finalizedText} ${trimmed}` : trimmed;
    onTranscribedText(() => combined);
    const elapsedSec =
      recordingStartedAtMs !== null
        ? Math.max(0, (Date.now() - recordingStartedAtMs) / 1000)
        : 0;
    onSegment({
      id: segmentId,
      text: trimmed,
      words: [],
      startTime: elapsedSec,
      endTime: elapsedSec,
      isFinal: false,
      timestamp: new Date().toISOString(),
    });
  }

  function emitFinalText(caption: string) {
    const trimmed = caption.trim();
    if (!trimmed) return;
    const segmentId = currentInterimId ?? nextSegmentId();
    currentInterimId = null;
    finalizedText = finalizedText ? `${finalizedText} ${trimmed}` : trimmed;
    onTranscribedText(() => finalizedText);
    const elapsedSec =
      recordingStartedAtMs !== null
        ? Math.max(0, (Date.now() - recordingStartedAtMs) / 1000)
        : 0;
    onSegment({
      id: segmentId,
      text: trimmed,
      words: [],
      startTime: elapsedSec,
      endTime: elapsedSec,
      isFinal: true,
      timestamp: new Date().toISOString(),
    });
  }

  function bindDeepgramMessageHandler(conn: DeepgramLiveConnection) {
    conn.on("message", (data: unknown) => {
      if (stale) return;

      if (isDeepgramSpeechStartedMessage(data)) {
        onSpeechActivity?.(true);
        return;
      }

      if (isDeepgramUtteranceEndMessage(data)) {
        onSpeechActivity?.(false);
        onUtteranceEnd?.();
        return;
      }

      if (!isDeepgramResultsMessage(data)) return;

      const alt = data.channel?.alternatives?.[0];
      if (!alt) return;
      const words: DeepgramWord[] = Array.isArray(alt.words) ? alt.words : [];
      const caption = extractDeepgramTranscript(data);

      if (caption === "") return;

      const isFinal = Boolean(data.is_final);
      const speechFinal = Boolean(data.speech_final);
      const segmentId = isFinal
        ? (currentInterimId ?? nextSegmentId())
        : (currentInterimId ??= nextSegmentId());

      if (isFinal) {
        finalizedText = finalizedText ? `${finalizedText} ${caption}` : caption;
        currentInterimId = null;
        onTranscribedText(() => finalizedText);
      } else {
        const combined = finalizedText
          ? `${finalizedText} ${caption}`
          : caption;
        onTranscribedText(() => combined);
      }

      const startTime = words.length > 0 ? (words[0].start ?? 0) : 0;
      const endTime = words.length > 0 ? (words[words.length - 1].end ?? 0) : 0;
      const primarySpeaker = words[0]?.speaker ?? data.channel?.speaker;

      const wordsData: TranscriptionWord[] = words.map((word) => ({
        word: word.word,
        punctuated_word: word.punctuated_word,
        start: word.start,
        end: word.end,
        confidence: word.confidence,
        speaker: word.speaker ?? data.channel?.speaker,
      }));

      const segment: TranscriptionSegment = {
        id: segmentId,
        text: caption,
        words: wordsData,
        startTime,
        endTime,
        confidence:
          words.length > 0
            ? words.reduce((acc, w) => acc + (w.confidence ?? 0), 0) /
              words.length
            : undefined,
        speaker: primarySpeaker,
        isFinal,
        timestamp: new Date().toISOString(),
      };
      onSegment(segment);

      if (speechFinal && isFinal) {
        onSpeechActivity?.(false);
        onUtteranceEnd?.();
      }
    });
  }

  function startDeepgramRecorder(
    media: MediaStream,
    conn: DeepgramLiveConnection,
  ): boolean {
    if (stale) return false;
    const started = tryStartMediaRecorder(media, 250, (candidate, err) => {
      console.warn(
        `[Deepgram] MediaRecorder(${candidate ?? "default"}) failed:`,
        err,
      );
    });
    if (!started) {
      onError(
        "Browser cannot start the audio recorder. Try restarting the app.",
      );
      teardown("error", "recorder_start_failed");
      return false;
    }
    const mic = started.recorder;
    mediaRecorder = mic;
    mic.ondataavailable = (e) => {
      if (stale || deepgramConn !== conn) return;
      if (e.data.size > 0) {
        try {
          conn.sendMedia(e.data);
        } catch {
          /* connection gone */
        }
      }
    };
    markRecordingStarted("deepgram");
    return true;
  }

  function scheduleReconnect(reason: string, err?: unknown) {
    if (stale || !mediaStream) return;
    if (reconnectAttempt >= DEEPGRAM_RECONNECT_MAX_ATTEMPTS) {
      onError(
        "Transcription connection lost. Please stop and start recording again.",
      );
      const code = err ? classifyErrorCode(err) : "websocket_error";
      teardown(code === "rate_limited" ? "rate_limited" : "error", code);
      return;
    }

    teardownTransport();
    setState("reconnecting");
    const delay = deepgramReconnectDelayMs(reconnectAttempt);
    reconnectAttempt++;

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void reconnectLive(reason);
    }, delay);
  }

  async function openDeepgramTransport(
    stt: Extract<ResolvedSttConfig, { provider: "deepgram" }>,
    media: MediaStream,
  ) {
    const conn = await connectDeepgramLiveFromByok({
      baseUrl: stt.baseUrl,
      token: stt.token,
      model: stt.model,
      language: stt.language,
      pipeline: "system",
    });
    if (stale) {
      closeDeepgramLive(conn);
      return;
    }
    deepgramConn = conn;
    bindDeepgramMessageHandler(conn);

    conn.on("open", () => {
      if (stale || deepgramConn !== conn) {
        closeDeepgramLive(conn);
        return;
      }
      reconnectAttempt = 0;
      if (startDeepgramRecorder(media, conn)) {
        setState("live");
      }
    });

    conn.on("close", () => {
      if (deepgramConn !== conn || stale) return;
      if (currentState === "live" || currentState === "reconnecting") {
        scheduleReconnect("websocket_closed");
        return;
      }
      onError(
        "Transcription connection closed before starting. Check your Deepgram key in Settings.",
      );
      teardown("error", "websocket_error");
    });

    conn.on("error", (error) => {
      console.error(
        "Deepgram connection error:",
        scrubSecrets(error instanceof Error ? error.message : String(error)),
      );
      if (deepgramConn !== conn || stale) return;
      if (currentState === "live" || currentState === "reconnecting") {
        scheduleReconnect("websocket_error", error);
        return;
      }
      const code = classifyErrorCode(error);
      onError(
        "Transcription connection error. Check your Deepgram key in Settings.",
      );
      teardown(code === "rate_limited" ? "rate_limited" : "error", code);
    });

    startDeepgramLiveConnection(conn);
  }

  async function openOpenAiRealtimeTransport(
    stt: Extract<ResolvedSttConfig, { provider: "openai" }>,
    media: MediaStream,
  ) {
    const rt = startOpenAiRealtimeStt({
      token: stt.token,
      model: stt.model,
      language: stt.language,
      autoCommitOnSilence: true,
      onOpen: () => {
        if (stale || openAiRt !== rt) {
          rt.close();
          return;
        }
        reconnectAttempt = 0;
        setState("live");
        markRecordingStarted("openai");
        void startOpenAiAudioPcm(media, (base64Chunk, rms) => {
          if (stale || openAiRt !== rt) return;
          rt.appendAudio(base64Chunk, rms);
        })
          .then((pcm) => {
            if (stale || openAiRt !== rt) {
              pcm.stop();
              return;
            }
            openAiPcm = pcm;
          })
          .catch((pcmErr) => {
            if (stale) return;
            const msg = scrubSecrets(
              pcmErr instanceof Error ? pcmErr.message : String(pcmErr),
            );
            onError(`Audio capture failed: ${msg}`);
            teardown("error", classifyErrorCode(pcmErr));
          });
      },
      onInterim: (text) => {
        if (stale || openAiRt !== rt) return;
        emitInterimText(text);
      },
      onFinal: (text) => {
        if (stale || openAiRt !== rt) return;
        emitFinalText(text);
        onSpeechActivity?.(false);
        onUtteranceEnd?.();
      },
      onSpeechStarted: () => {
        if (stale || openAiRt !== rt) return;
        onSpeechActivity?.(true);
      },
      onSpeechStopped: () => {
        if (stale || openAiRt !== rt) return;
        onSpeechActivity?.(false);
      },
      onError: (err) => {
        if (stale || openAiRt !== rt) return;
        const msg = scrubSecrets(err.message);
        console.error("OpenAI Realtime STT error:", msg);
        if (currentState === "live" || currentState === "reconnecting") {
          scheduleReconnect("openai_realtime_error", err);
          return;
        }
        const code = classifyErrorCode(err);
        onError(msg || "OpenAI Realtime transcription failed.");
        teardown(code === "rate_limited" ? "rate_limited" : "error", code);
      },
      onClose: () => {
        if (openAiRt !== rt || stale) return;
        if (currentState === "live" || currentState === "reconnecting") {
          scheduleReconnect("openai_realtime_closed");
          return;
        }
        onError(
          "OpenAI Realtime transcription closed before starting. Check your API key in Settings.",
        );
        teardown("error", "websocket_error");
      },
    });
    openAiRt = rt;
  }

  function openOpenAiSlicedTransport(
    stt: Extract<ResolvedSttConfig, { provider: "openai" }>,
    media: MediaStream,
  ) {
    slicedStt = startSlicedAudioTranscription({
      stream: media,
      baseUrl: stt.baseUrl,
      apiKey: stt.token,
      model: stt.model,
      language: stt.language,
      sliceMs: 4_000,
      onTranscript: (text) => {
        if (stale) return;
        emitFinalText(text);
        onUtteranceEnd?.();
      },
      onError: (err) => {
        if (stale) return;
        const msg = scrubSecrets(err.message);
        console.error("OpenAI-compatible STT error:", msg);
        onError(msg || "Transcription request failed.");
        const code = classifyErrorCode(err);
        const rawStatus =
          "status" in err ? (err as { status?: unknown }).status : null;
        const status = typeof rawStatus === "number" ? rawStatus : null;
        const isPermanentHttpError =
          code === "http_401" ||
          code === "http_403" ||
          code === "http_404" ||
          status === 401 ||
          status === 403 ||
          status === 404;
        if (isPermanentHttpError || /MediaRecorder/i.test(msg)) {
          teardown("error", code);
        }
      },
    });
    if (!stale && mediaStream) {
    setState("live");
    markRecordingStarted("openai");
  }
  }

  async function openTransport(stt: ResolvedSttConfig, media: MediaStream) {
    if (stt.provider === "deepgram") {
      await openDeepgramTransport(stt, media);
      return;
    }
    if (shouldUseOpenAiRealtimeStt(stt)) {
      await openOpenAiRealtimeTransport(stt, media);
      return;
    }
    openOpenAiSlicedTransport(stt, media);
  }

  async function reconnectLive(reason: string) {
    if (stale || !mediaStream) return;
    const media = mediaStream;
    setState("reconnecting");
    try {
      clearByokCache();
      const cfg = await getByok();
      const stt = resolveSttConfig(cfg);
      if (stale) return;
      activeStt = stt;
      await openTransport(stt, media);
    } catch (e) {
      console.error(
        "STT reconnect failed:",
        scrubSecrets(e instanceof Error ? e.message : String(e)),
      );
      if (stale) return;
      scheduleReconnect(reason, e);
    }
  }

  // 1. Validate BYOK STT config FIRST before prompting for screen/system audio.
  setState("fetching-key");
  let initialCfg: Awaited<ReturnType<typeof getByok>>;
  let initialStt: ResolvedSttConfig;
  try {
    clearByokCache();
    initialCfg = await getByok();
    initialStt = resolveSttConfig(initialCfg);
    activeStt = initialStt;
  } catch (err) {
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
    onError(msg || "Configure your transcription API key in Settings.");
    setState("idle");
    return handle;
  }

  if (stale) {
    setState("idle");
    return handle;
  }

  // 2. Capture system audio loopback.
  let media: MediaStream;
  try {
    media = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
    });
    media.getVideoTracks().forEach((track) => track.stop());
    if (media.getAudioTracks().length === 0) {
      media.getTracks().forEach((t) => t.stop());
      throw new Error("No system audio track available");
    }
  } catch (error) {
    const msg = scrubSecrets(
      error instanceof Error ? error.message : String(error),
    );
    const isWin =
      typeof window !== "undefined" && window.electronAPI?.platform === "win32";
    const hint = isElectron
      ? isWin
        ? "Ensure audio playback is active and Sound permissions are enabled in Windows Settings, then try again."
        : "Grant Screen Recording permission in System Settings, then try again."
      : 'Pick the tab or window playing audio and enable "Share audio".';
    onError(`Could not capture system audio. ${hint} (${msg})`);
    setState("idle");
    return handle;
  }

  if (stale) {
    media.getTracks().forEach((t) => t.stop());
    setState("idle");
    return handle;
  }
  mediaStream = media;
  for (const track of media.getAudioTracks()) {
    track.addEventListener(
      "ended",
      () => {
        if (stale) return;
        teardown("ok", null);
      },
      { once: true },
    );
  }
  onMediaStream?.(media);

  // 3. Open STT transport.
  setState("connecting");
  try {
    await openTransport(initialStt, media);
  } catch (e) {
    const msg = scrubSecrets(e instanceof Error ? e.message : String(e));
    console.error("Failed to start STT session:", msg);
    onError(
      msg || "Failed to connect to transcription service. Please try again.",
    );
    const code = classifyErrorCode(e);
    teardown(code === "rate_limited" ? "rate_limited" : "error", code);
  }

  return handle;
}
