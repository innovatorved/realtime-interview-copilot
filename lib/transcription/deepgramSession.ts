/** Plain-TS live transcription session for the dual-channel interview pipeline (BYOK).
 *
 *  Captures system audio (`Interviewer`) via `getDisplayMedia` and optional
 *  candidate microphone audio (`Me`) via `getUserMedia` with echo cancellation
 *  and noise suppression. Supports OpenAI Speech-to-Text (Realtime WebSocket for
 *  api.openai.com, ~4s WebM `/audio/transcriptions` slices for compatible servers)
 *  and Deepgram BYOK WebSocket, tagging every emitted segment with deterministic
 *  `audioChannel` and `speakerRole` metadata. */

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
  acquireMicStreamWithFallback,
  listAudioInputDevices,
  normalizeMicDeviceId,
} from "@/lib/transcription/audioDevices";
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
  computeDeepgramGraceHoldMs,
  normalizePauseTimingPreset,
  type PauseTimingPresetId,
} from "@/lib/transcription/pauseTimingPresets";
import {
  extractDeepgramTranscript,
  reportSttUsageTelemetry,
  stopMediaRecorderSafe,
  stopMediaStreamSafe,
} from "@/lib/transcription/sttHelpers";
import {
  formatOpenAiSttPrompt,
  resolveSttVocabulary,
  type VocabularyProfileInput,
} from "@/lib/transcription/sttVocabulary";
import type {
  AudioChannel,
  SpeakerRole,
  TranscriptionSegment,
  TranscriptionWord,
} from "@/lib/types";

export const DEVICE_CHANGE_DEBOUNCE_MS = 350;

export type SessionState =
  | "idle"
  | "fetching-key"
  | "connecting"
  | "live"
  | "reconnecting"
  | "paused";

export type MicChannelStatus =
  | "off"
  | "active"
  | "muted"
  | "denied"
  | "unavailable";

export interface AudioRecoveryInfo {
  notice: string | null;
  disconnectedDeviceLabel?: string | null;
  activeMicDeviceId?: string | null;
  activeMicLabel?: string | null;
}

interface DeepgramWord {
  word: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  confidence?: number;
  speaker?: number;
}

interface ChannelRuntime {
  channel: AudioChannel;
  role: SpeakerRole;
  enabled: boolean;
  interimId: string | null;
  startedAtMs: number | null;
  stream: MediaStream | null;
  mediaRecorder: MediaRecorder | null;
  deepgramConn: DeepgramLiveConnection | null;
  openAiRt: OpenAiRealtimeSttHandle | null;
  openAiPcm: OpenAiAudioPcmHandle | null;
  slicedStt: SlicedAudioTranscriptionHandle | null;
}

export interface DeepgramSessionCallbacks {
  isElectron: boolean;
  initialText?: string;
  initialSystemEnabled?: boolean;
  initialMicEnabled?: boolean;
  initialMicDeviceId?: string | null;
  initialPauseTimingPreset?: PauseTimingPresetId;
  deviceChangeDebounceMs?: number;
  vocabularyProfile?: VocabularyProfileInput | null;
  nextSegmentId: () => string;
  onState: (state: SessionState) => void;
  onError: (message: string) => void;
  onTranscribedText: (updater: (prev: string) => string) => void;
  /** Emits only the current interim system caption (or "" when cleared) without
   *  concatenating finalized history on every partial word. */
  onInterimText?: (text: string) => void;
  onSegment: (segment: TranscriptionSegment) => void;
  onSpeechActivity?: (speaking: boolean) => void;
  onUtteranceEnd?: () => void;
  onMediaStream?: (stream: MediaStream | null) => void;
  onMicMediaStream?: (stream: MediaStream | null) => void;
  /** Optional shared-analyser RMS reader for sliced STT silence gating. */
  getChannelRms?: (channel: AudioChannel) => number | null;
  onMicStatus?: (status: MicChannelStatus, message?: string) => void;
  onAudioRecovery?: (info: AudioRecoveryInfo) => void;
}

export interface DeepgramSessionHandle {
  stop: () => void;
  resetText: () => void;
  setSystemEnabled: (enabled: boolean) => void;
  setMicEnabled: (enabled: boolean) => Promise<void>;
  reconnectAudio: () => Promise<void>;
  setMicDeviceId: (deviceId: string | null) => Promise<void>;
  setPauseTimingPreset: (preset: PauseTimingPresetId) => void;
}

function createChannelRuntime(
  channel: AudioChannel,
  enabled: boolean,
): ChannelRuntime {
  return {
    channel,
    role: channel === "system" ? "interviewer" : "candidate",
    enabled,
    interimId: null,
    startedAtMs: null,
    stream: null,
    mediaRecorder: null,
    deepgramConn: null,
    openAiRt: null,
    openAiPcm: null,
    slicedStt: null,
  };
}

function classifyMicError(err: unknown): {
  status: "denied" | "unavailable";
  message: string;
} {
  const name = err instanceof Error ? err.name : "";
  const raw = scrubSecrets(err instanceof Error ? err.message : String(err));
  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError" ||
    /denied|permission/i.test(raw)
  ) {
    return {
      status: "denied",
      message:
        "Microphone permission denied — system audio transcription continues.",
    };
  }
  return {
    status: "unavailable",
    message:
      raw && raw !== "[object Object]"
        ? `Microphone unavailable (${raw}) — system audio transcription continues.`
        : "No microphone detected — system audio transcription continues.",
  };
}

/** Start a BYOK dual-channel live transcription session (OpenAI STT or Deepgram). */
export async function startDeepgramSession(
  callbacks: DeepgramSessionCallbacks,
): Promise<DeepgramSessionHandle> {
  const {
    isElectron,
    initialText = "",
    initialSystemEnabled = true,
    initialMicEnabled = false,
    initialMicDeviceId = null,
    initialPauseTimingPreset,
    deviceChangeDebounceMs = DEVICE_CHANGE_DEBOUNCE_MS,
    vocabularyProfile = null,
    nextSegmentId,
    onState,
    onError,
    onTranscribedText,
    onInterimText,
    onSegment,
    onSpeechActivity,
    onUtteranceEnd,
    onMediaStream,
    onMicMediaStream,
    getChannelRms,
    onMicStatus,
    onAudioRecovery,
  } = callbacks;

  const systemRt = createChannelRuntime("system", initialSystemEnabled);
  const micRt = createChannelRuntime("mic", initialMicEnabled);

  let stale = false;
  let currentState: SessionState = "idle";
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let micReconnectAttempt = 0;
  let micReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let recordingStarted = false;
  let recordingStartedAtMs: number | null = null;
  let telemetryReported = false;
  let micStartingPromise: Promise<void> | null = null;
  let audioReconnectPromise: Promise<void> | null = null;
  let currentPauseTimingPreset: PauseTimingPresetId =
    normalizePauseTimingPreset(initialPauseTimingPreset);
  let connectedDeepgramPreset: PauseTimingPresetId | null = null;
  let deepgramGraceTimer: ReturnType<typeof setTimeout> | null = null;

  function clearDeepgramGraceTimer() {
    if (deepgramGraceTimer !== null) {
      clearTimeout(deepgramGraceTimer);
      deepgramGraceTimer = null;
    }
  }

  function scheduleDeepgramSystemUtteranceEnd() {
    const graceMs = computeDeepgramGraceHoldMs(
      connectedDeepgramPreset,
      currentPauseTimingPreset,
    );
    if (graceMs <= 0) {
      clearDeepgramGraceTimer();
      onSpeechActivity?.(false);
      onUtteranceEnd?.();
      return;
    }
    if (deepgramGraceTimer !== null) return;
    deepgramGraceTimer = setTimeout(() => {
      deepgramGraceTimer = null;
      if (stale || !systemRt.enabled) return;
      onSpeechActivity?.(false);
      onUtteranceEnd?.();
    }, graceMs);
  }

  let selectedMicDeviceId: string | null =
    normalizeMicDeviceId(initialMicDeviceId);
  let activeMicDeviceId: string | null = null;
  let activeMicLabel: string | null = null;
  let lastKnownSelectedMicLabel: string | null = null;
  let micUsingFallback = false;
  let micGeneration = 0;
  let micRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingDisconnectedLabel: string | null = null;
  let deviceChangeListenerAttached = false;

  let activeStt: ResolvedSttConfig | null = null;
  let finalizedText = initialText.trim();

  function setState(s: SessionState) {
    currentState = s;
    onState(s);
  }

  function isSessionIdle(): boolean {
    return currentState === "idle";
  }

  function emitAudioRecovery(
    notice: string | null,
    disconnectedDeviceLabel: string | null = null,
  ) {
    onAudioRecovery?.({
      notice,
      disconnectedDeviceLabel,
      activeMicDeviceId,
      activeMicLabel,
    });
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function clearMicReconnectTimer() {
    if (micReconnectTimer !== null) {
      clearTimeout(micReconnectTimer);
      micReconnectTimer = null;
    }
  }

  function isChannelTransportConnected(rt: ChannelRuntime): boolean {
    return Boolean(rt.deepgramConn || rt.openAiRt || rt.slicedStt);
  }

  function clearMicRecoveryTimer() {
    if (micRecoveryTimer !== null) {
      clearTimeout(micRecoveryTimer);
      micRecoveryTimer = null;
    }
    pendingDisconnectedLabel = null;
  }

  function hasLiveAudioTrack(stream: MediaStream | null): boolean {
    if (!stream) return false;
    const tracks = stream.getAudioTracks();
    return (
      tracks.length > 0 &&
      tracks.some((t) => (t.readyState ?? "live") !== "ended")
    );
  }

  function handleDeviceChange() {
    scheduleMicRecovery("devicechange");
  }

  function attachDeviceChangeListener() {
    if (
      deviceChangeListenerAttached ||
      typeof navigator === "undefined" ||
      typeof navigator.mediaDevices?.addEventListener !== "function"
    ) {
      return;
    }
    navigator.mediaDevices.addEventListener("devicechange", handleDeviceChange);
    deviceChangeListenerAttached = true;
  }

  function detachDeviceChangeListener() {
    if (!deviceChangeListenerAttached) return;
    if (
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.removeEventListener === "function"
    ) {
      navigator.mediaDevices.removeEventListener(
        "devicechange",
        handleDeviceChange,
      );
    }
    deviceChangeListenerAttached = false;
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

  function teardownChannelTransport(rt: ChannelRuntime) {
    if (rt.channel === "system") {
      clearDeepgramGraceTimer();
      connectedDeepgramPreset = null;
    }
    stopMediaRecorderSafe(rt.mediaRecorder);
    rt.mediaRecorder = null;
    if (rt.openAiPcm) {
      rt.openAiPcm.stop();
      rt.openAiPcm = null;
    }
    if (rt.openAiRt) {
      rt.openAiRt.close();
      rt.openAiRt = null;
    }
    if (rt.slicedStt) {
      rt.slicedStt.stop();
      rt.slicedStt = null;
    }
    if (rt.deepgramConn) {
      closeDeepgramLive(rt.deepgramConn);
      rt.deepgramConn = null;
    }
    rt.interimId = null;
  }

  function teardownMicChannel(nextStatus: MicChannelStatus, message?: string) {
    clearMicReconnectTimer();
    micReconnectAttempt = 0;
    teardownChannelTransport(micRt);
    onMicMediaStream?.(null);
    stopMediaStreamSafe(micRt.stream);
    micRt.stream = null;
    micRt.startedAtMs = null;
    onMicStatus?.(nextStatus, message);
  }

  function teardownSystemMediaStream() {
    onMediaStream?.(null);
    onSpeechActivity?.(false);
    stopMediaStreamSafe(systemRt.stream);
    systemRt.stream = null;
    systemRt.startedAtMs = null;
    recordingStarted = false;
  }

  function teardown(
    telemetryStatus: "ok" | "error" | "rate_limited" = "ok",
    errorCode: string | null = null,
  ) {
    micGeneration++;
    clearReconnectTimer();
    clearMicReconnectTimer();
    clearMicRecoveryTimer();
    detachDeviceChangeListener();
    reportSessionTelemetry(telemetryStatus, errorCode);
    teardownChannelTransport(systemRt);
    teardownSystemMediaStream();
    teardownMicChannel("off");
    activeMicDeviceId = null;
    activeMicLabel = null;
    micUsingFallback = false;
    emitAudioRecovery(null, null);
    setState("idle");
  }

  function stop() {
    stale = true;
    teardown("ok", null);
  }

  function markRecordingStarted(provider: "openai" | "deepgram") {
    if (recordingStarted) return;
    recordingStarted = true;
    if (recordingStartedAtMs === null) {
      recordingStartedAtMs = Date.now();
    }
    trackAnalyticsEvent("recording_started", {
      platform: isElectron ? "electron" : "browser",
      capture_mode: micRt.stream
        ? "dual_channel_system_mic"
        : "system_audio_loopback",
      stt_provider: provider,
    });
  }

  function currentElapsedSec(): number {
    return recordingStartedAtMs !== null
      ? Math.max(0, (Date.now() - recordingStartedAtMs) / 1000)
      : 0;
  }

  function emitInterimText(rt: ChannelRuntime, caption: string) {
    if (!rt.enabled) return;
    const trimmed = caption.trim();
    if (!trimmed) return;
    const segmentId = (rt.interimId ??= nextSegmentId());
    if (rt.channel === "system") {
      if (onInterimText) {
        onInterimText(trimmed);
      } else {
        onTranscribedText(() => trimmed);
      }
    }
    const elapsedSec = currentElapsedSec();
    onSegment({
      id: segmentId,
      text: trimmed,
      words: [],
      startTime: elapsedSec,
      endTime: elapsedSec,
      audioChannel: rt.channel,
      speakerRole: rt.role,
      isFinal: false,
      timestamp: new Date().toISOString(),
    });
  }

  function emitFinalText(rt: ChannelRuntime, caption: string) {
    if (!rt.enabled) return;
    const trimmed = caption.trim();
    if (!trimmed) return;
    const segmentId = rt.interimId ?? nextSegmentId();
    rt.interimId = null;
    finalizedText = finalizedText ? `${finalizedText} ${trimmed}` : trimmed;
    if (rt.channel === "system") {
      onInterimText?.("");
    }
    onTranscribedText(() => finalizedText);
    const elapsedSec = currentElapsedSec();
    onSegment({
      id: segmentId,
      text: trimmed,
      words: [],
      startTime: elapsedSec,
      endTime: elapsedSec,
      audioChannel: rt.channel,
      speakerRole: rt.role,
      isFinal: true,
      timestamp: new Date().toISOString(),
    });
  }

  function bindDeepgramMessageHandler(
    rt: ChannelRuntime,
    conn: DeepgramLiveConnection,
  ) {
    const isSystem = rt.channel === "system";
    conn.on("message", (data: unknown) => {
      if (stale || rt.deepgramConn !== conn || !rt.enabled) return;

      if (isDeepgramSpeechStartedMessage(data)) {
        if (isSystem) {
          clearDeepgramGraceTimer();
          onSpeechActivity?.(true);
        }
        return;
      }

      if (isDeepgramUtteranceEndMessage(data)) {
        if (isSystem) {
          scheduleDeepgramSystemUtteranceEnd();
        }
        return;
      }

      if (!isDeepgramResultsMessage(data)) return;

      const alt = data.channel?.alternatives?.[0];
      if (!alt) return;
      const words: DeepgramWord[] = Array.isArray(alt.words) ? alt.words : [];
      const caption = extractDeepgramTranscript(data);

      if (caption === "") return;

      if (isSystem) {
        clearDeepgramGraceTimer();
      }

      const isFinal = Boolean(data.is_final);
      const speechFinal = Boolean(data.speech_final);
      const segmentId = isFinal
        ? (rt.interimId ?? nextSegmentId())
        : (rt.interimId ??= nextSegmentId());

      if (isFinal) {
        finalizedText = finalizedText ? `${finalizedText} ${caption}` : caption;
        rt.interimId = null;
        if (isSystem) {
          onInterimText?.("");
        }
        onTranscribedText(() => finalizedText);
      } else if (isSystem) {
        if (onInterimText) {
          onInterimText(caption);
        } else {
          onTranscribedText(() => caption);
        }
      }

      const channelOffsetSec =
        rt.startedAtMs !== null && recordingStartedAtMs !== null
          ? Math.max(0, (rt.startedAtMs - recordingStartedAtMs) / 1000)
          : 0;
      const fallbackElapsed = currentElapsedSec();
      const startTime =
        words.length > 0
          ? (words[0].start ?? 0) + channelOffsetSec
          : fallbackElapsed;
      const endTime =
        words.length > 0
          ? (words[words.length - 1].end ?? 0) + channelOffsetSec
          : fallbackElapsed;
      const primarySpeaker = words[0]?.speaker ?? data.channel?.speaker;

      const wordsData: TranscriptionWord[] = words.map((word) => ({
        word: word.word,
        punctuated_word: word.punctuated_word,
        start:
          typeof word.start === "number"
            ? word.start + channelOffsetSec
            : undefined,
        end:
          typeof word.end === "number"
            ? word.end + channelOffsetSec
            : undefined,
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
        audioChannel: rt.channel,
        speakerRole: rt.role,
        isFinal,
        timestamp: new Date().toISOString(),
      };
      onSegment(segment);

      if (isSystem && speechFinal && isFinal) {
        scheduleDeepgramSystemUtteranceEnd();
      }
    });
  }

  function startDeepgramRecorder(
    rt: ChannelRuntime,
    media: MediaStream,
    conn: DeepgramLiveConnection,
  ): boolean {
    if (stale) return false;
    const started = tryStartMediaRecorder(media, 250, (candidate, err) => {
      console.warn(
        `[Deepgram:${rt.channel}] MediaRecorder(${candidate ?? "default"}) failed:`,
        err,
      );
    });
    if (!started) {
      if (rt.channel === "system") {
        onError(
          "Browser cannot start the audio recorder. Try restarting the app.",
        );
        teardown("error", "recorder_start_failed");
      } else {
        teardownMicChannel(
          "unavailable",
          "Could not start microphone recorder — system audio transcription continues.",
        );
      }
      return false;
    }
    const recorder = started.recorder;
    rt.mediaRecorder = recorder;
    recorder.ondataavailable = (e) => {
      if (stale || rt.deepgramConn !== conn) return;
      if (e.data.size > 0) {
        try {
          conn.sendMedia(e.data);
        } catch {
          /* connection gone */
        }
      }
    };
    if (rt.channel === "system") {
      markRecordingStarted("deepgram");
    }
    return true;
  }

  function scheduleReconnect(reason: string, err?: unknown) {
    if (stale || !systemRt.stream) return;
    if (reconnectAttempt >= DEEPGRAM_RECONNECT_MAX_ATTEMPTS) {
      onError(
        "Transcription connection lost and recording stopped. Click Start to record again.",
      );
      const code = err ? classifyErrorCode(err) : "websocket_error";
      teardown(code === "rate_limited" ? "rate_limited" : "error", code);
      return;
    }

    teardownChannelTransport(systemRt);
    setState("reconnecting");
    const delay = deepgramReconnectDelayMs(reconnectAttempt);
    reconnectAttempt++;

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void reconnectLive(reason);
    }, delay);
  }

  function scheduleMicReconnect(reason: string, exhaustedMessage: string) {
    if (stale || !micRt.enabled || !micRt.stream || !systemRt.stream) return;
    if (micReconnectAttempt >= DEEPGRAM_RECONNECT_MAX_ATTEMPTS) {
      teardownMicChannel("unavailable", exhaustedMessage);
      return;
    }

    clearMicReconnectTimer();
    teardownChannelTransport(micRt);
    const delay = deepgramReconnectDelayMs(micReconnectAttempt);
    micReconnectAttempt++;

    micReconnectTimer = setTimeout(() => {
      micReconnectTimer = null;
      void reconnectMic(reason, exhaustedMessage);
    }, delay);
  }

  async function reconnectMic(reason: string, exhaustedMessage: string) {
    if (stale || !micRt.enabled || !micRt.stream || !systemRt.stream) return;
    const media = micRt.stream;
    const stt = activeStt;
    if (!stt) return;
    try {
      await openChannelTransport(micRt, stt, media);
    } catch (err) {
      console.error(
        "Mic STT reconnect failed:",
        scrubSecrets(err instanceof Error ? err.message : String(err)),
      );
      if (stale || !micRt.enabled || micRt.stream !== media) return;
      scheduleMicReconnect(reason, exhaustedMessage);
    }
  }

  async function openDeepgramTransport(
    rt: ChannelRuntime,
    stt: Extract<ResolvedSttConfig, { provider: "deepgram" }>,
    media: MediaStream,
  ) {
    const isSystem = rt.channel === "system";
    const connectPreset = currentPauseTimingPreset;
    const vocabularyTerms = resolveSttVocabulary({
      customVocabulary: stt.customVocabulary,
      autoExtractVocabulary: stt.autoExtractVocabulary,
      profile: vocabularyProfile,
    });
    const conn = await connectDeepgramLiveFromByok({
      baseUrl: stt.baseUrl,
      token: stt.token,
      model: stt.model,
      language: stt.language,
      pipeline: isSystem ? "system" : "mic",
      pauseTimingPreset: connectPreset,
      vocabularyTerms,
    });
    if (
      stale ||
      (isSystem ? !systemRt.stream : !micRt.enabled || !micRt.stream)
    ) {
      closeDeepgramLive(conn);
      return;
    }
    rt.deepgramConn = conn;
    if (isSystem) {
      connectedDeepgramPreset = connectPreset;
    }
    bindDeepgramMessageHandler(rt, conn);

    conn.on("open", () => {
      if (stale || rt.deepgramConn !== conn) {
        closeDeepgramLive(conn);
        return;
      }
      if (isSystem) {
        reconnectAttempt = 0;
        if (startDeepgramRecorder(rt, media, conn)) {
          setState("live");
        }
      } else if (startDeepgramRecorder(rt, media, conn)) {
        micReconnectAttempt = 0;
      }
    });

    conn.on("close", () => {
      if (rt.deepgramConn !== conn || stale) return;
      if (!isSystem) {
        if (micRt.enabled) {
          scheduleMicReconnect(
            "mic_websocket_closed",
            "Microphone transcription disconnected — click Mic · Me to reconnect.",
          );
        }
        return;
      }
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
        `Deepgram (${rt.channel}) connection error:`,
        scrubSecrets(error instanceof Error ? error.message : String(error)),
      );
      if (rt.deepgramConn !== conn || stale) return;
      if (!isSystem) {
        if (micRt.enabled) {
          scheduleMicReconnect(
            "mic_websocket_error",
            "Microphone transcription error — system audio continues.",
          );
        }
        return;
      }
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
    rt: ChannelRuntime,
    stt: Extract<ResolvedSttConfig, { provider: "openai" }>,
    media: MediaStream,
  ) {
    const isSystem = rt.channel === "system";
    const vocabularyTerms = resolveSttVocabulary({
      customVocabulary: stt.customVocabulary,
      autoExtractVocabulary: stt.autoExtractVocabulary,
      profile: vocabularyProfile,
    });
    const openAiPrompt = formatOpenAiSttPrompt(vocabularyTerms);
    const rtHandle = startOpenAiRealtimeStt({
      token: stt.token,
      model: stt.model,
      language: stt.language,
      pauseTimingPreset: currentPauseTimingPreset,
      prompt: openAiPrompt,
      autoCommitOnSilence: true,
      onOpen: () => {
        if (stale || rt.openAiRt !== rtHandle) {
          rtHandle.close();
          return;
        }
        if (isSystem) {
          reconnectAttempt = 0;
          setState("live");
          markRecordingStarted("openai");
        } else {
          micReconnectAttempt = 0;
        }
        void startOpenAiAudioPcm(media, (base64Chunk, rms) => {
          if (stale || rt.openAiRt !== rtHandle || !rt.enabled) return;
          rtHandle.appendAudio(base64Chunk, rms);
        })
          .then((pcm) => {
            if (stale || rt.openAiRt !== rtHandle) {
              pcm.stop();
              return;
            }
            rt.openAiPcm = pcm;
          })
          .catch((pcmErr) => {
            if (stale) return;
            const msg = scrubSecrets(
              pcmErr instanceof Error ? pcmErr.message : String(pcmErr),
            );
            if (isSystem) {
              onError(`Audio capture failed: ${msg}`);
              teardown("error", classifyErrorCode(pcmErr));
            } else {
              teardownMicChannel(
                "unavailable",
                `Microphone capture failed (${msg}) — system audio continues.`,
              );
            }
          });
      },
      onInterim: (text) => {
        if (stale || rt.openAiRt !== rtHandle) return;
        emitInterimText(rt, text);
      },
      onFinal: (text) => {
        if (stale || rt.openAiRt !== rtHandle) return;
        emitFinalText(rt, text);
        if (isSystem && rt.enabled) {
          onSpeechActivity?.(false);
          onUtteranceEnd?.();
        }
      },
      onSpeechStarted: () => {
        if (stale || rt.openAiRt !== rtHandle || !rt.enabled) return;
        if (isSystem) onSpeechActivity?.(true);
      },
      onSpeechStopped: () => {
        if (stale || rt.openAiRt !== rtHandle) return;
        if (isSystem) onSpeechActivity?.(false);
      },
      onError: (err) => {
        if (stale || rt.openAiRt !== rtHandle) return;
        const msg = scrubSecrets(err.message);
        console.error(`OpenAI Realtime STT (${rt.channel}) error:`, msg);
        if (!isSystem) {
          if (micRt.enabled) {
            scheduleMicReconnect(
              "mic_openai_realtime_error",
              "Microphone transcription failed — system audio continues.",
            );
          }
          return;
        }
        if (currentState === "live" || currentState === "reconnecting") {
          scheduleReconnect("openai_realtime_error", err);
          return;
        }
        const code = classifyErrorCode(err);
        onError(msg || "OpenAI Realtime transcription failed.");
        teardown(code === "rate_limited" ? "rate_limited" : "error", code);
      },
      onClose: () => {
        if (rt.openAiRt !== rtHandle || stale) return;
        if (!isSystem) {
          if (micRt.enabled) {
            scheduleMicReconnect(
              "mic_openai_realtime_closed",
              "Microphone transcription closed — click Mic · Me to reconnect.",
            );
          }
          return;
        }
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
    rt.openAiRt = rtHandle;
  }

  function openOpenAiSlicedTransport(
    rt: ChannelRuntime,
    stt: Extract<ResolvedSttConfig, { provider: "openai" }>,
    media: MediaStream,
  ) {
    const isSystem = rt.channel === "system";
    const vocabularyTerms = resolveSttVocabulary({
      customVocabulary: stt.customVocabulary,
      autoExtractVocabulary: stt.autoExtractVocabulary,
      profile: vocabularyProfile,
    });
    const openAiPrompt = formatOpenAiSttPrompt(vocabularyTerms);
    let tornDown = false;
    rt.slicedStt = startSlicedAudioTranscription({
      stream: media,
      baseUrl: stt.baseUrl,
      apiKey: stt.token,
      model: stt.model,
      language: stt.language,
      prompt: openAiPrompt,
      sliceMs: 4_000,
      getChannelRms: getChannelRms
        ? () => getChannelRms(rt.channel)
        : undefined,
      onTranscript: (text) => {
        if (stale || tornDown || !rt.enabled) return;
        emitFinalText(rt, text);
        if (isSystem) onUtteranceEnd?.();
      },
      onStateChange: (state) => {
        if (!isSystem || stale || tornDown) return;
        setState(state);
      },
      onError: (err, meta) => {
        if (stale || tornDown) return;
        const msg = scrubSecrets(err.message);
        console.error(`OpenAI-compatible STT (${rt.channel}) error:`, msg);
        if (!isSystem) {
          if (meta?.fatal || meta?.exhausted || /MediaRecorder/i.test(msg)) {
            tornDown = true;
            teardownMicChannel(
              "unavailable",
              "Microphone recorder stopped — system audio continues.",
            );
          }
          return;
        }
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
        if (
          meta?.fatal ||
          meta?.exhausted ||
          isPermanentHttpError ||
          /MediaRecorder/i.test(msg)
        ) {
          tornDown = true;
          teardown(code === "rate_limited" ? "rate_limited" : "error", code);
        }
      },
    });
    if (!tornDown && !stale && isSystem && systemRt.stream) {
      setState("live");
      markRecordingStarted("openai");
    }
  }

  async function openChannelTransport(
    rt: ChannelRuntime,
    stt: ResolvedSttConfig,
    media: MediaStream,
  ) {
    if (stt.provider === "deepgram") {
      await openDeepgramTransport(rt, stt, media);
      return;
    }
    if (shouldUseOpenAiRealtimeStt(stt)) {
      await openOpenAiRealtimeTransport(rt, stt, media);
      return;
    }
    openOpenAiSlicedTransport(rt, stt, media);
  }

  function scheduleMicRecovery(
    reason: "ended" | "devicechange",
    disconnectedLabel: string | null = null,
  ) {
    if (stale || currentState === "idle" || !micRt.enabled) return;
    if (disconnectedLabel) {
      pendingDisconnectedLabel = disconnectedLabel;
    }
    if (micRecoveryTimer !== null) {
      clearTimeout(micRecoveryTimer);
    }
    micRecoveryTimer = setTimeout(() => {
      micRecoveryTimer = null;
      const droppedLabel = pendingDisconnectedLabel;
      pendingDisconnectedLabel = null;
      void evaluateAndRecoverMic(reason, droppedLabel);
    }, deviceChangeDebounceMs);
  }

  async function evaluateAndRecoverMic(
    reason: "ended" | "devicechange",
    droppedLabel: string | null,
  ) {
    if (stale || currentState === "idle" || !micRt.enabled || !activeStt) {
      return;
    }
    const streamAlive = hasLiveAudioTrack(micRt.stream);
    if (reason === "ended" || !streamAlive) {
      await startMicCapture({
        forceReacquire: true,
        disconnectedLabel: droppedLabel,
      });
      return;
    }

    // Stream is currently alive; check whether devices changed in a way that
    // requires switching (e.g. saved device reconnected, active device vanished,
    // or OS default microphone changed while tracking default).
    const devices = await listAudioInputDevices();
    if (stale || isSessionIdle() || !micRt.enabled) return;
    if (devices.length === 0) return;

    if (
      micUsingFallback &&
      selectedMicDeviceId &&
      devices.some((d) => d.deviceId === selectedMicDeviceId)
    ) {
      await startMicCapture({ forceReacquire: true });
      return;
    }

    if (
      activeMicDeviceId &&
      !devices.some((d) => d.deviceId === activeMicDeviceId)
    ) {
      const label = activeMicLabel ?? lastKnownSelectedMicLabel;
      await startMicCapture({
        forceReacquire: true,
        disconnectedLabel: label,
      });
      return;
    }

    if (!selectedMicDeviceId && activeMicLabel) {
      const defaultDev = devices.find((d) => d.isDefault);
      if (
        defaultDev &&
        defaultDev.label &&
        defaultDev.label !== activeMicLabel
      ) {
        await startMicCapture({ forceReacquire: true });
      }
    }
  }

  async function startMicCapture(options?: {
    forceReacquire?: boolean;
    disconnectedLabel?: string | null;
  }): Promise<void> {
    if (stale || !micRt.enabled || !activeStt || currentState === "idle") {
      return;
    }
    const forceReacquire = Boolean(options?.forceReacquire);
    if (!forceReacquire && hasLiveAudioTrack(micRt.stream)) {
      for (const track of micRt.stream!.getAudioTracks()) {
        track.enabled = true;
      }
      onMicStatus?.("active");
      return;
    }
    if (!forceReacquire && micStartingPromise) return micStartingPromise;

    const gen = ++micGeneration;

    const run = (async () => {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        teardownMicChannel(
          "unavailable",
          "Microphone capture is not supported in this environment.",
        );
        return;
      }

      if (
        forceReacquire &&
        (micRt.stream ||
          micRt.deepgramConn ||
          micRt.openAiRt ||
          micRt.slicedStt)
      ) {
        teardownChannelTransport(micRt);
        onMicMediaStream?.(null);
        stopMediaStreamSafe(micRt.stream);
        micRt.stream = null;
        micRt.startedAtMs = null;
      }

      let micStream: MediaStream;
      let usedFallback = false;
      try {
        const acquired =
          await acquireMicStreamWithFallback(selectedMicDeviceId);
        micStream = acquired.stream;
        usedFallback = acquired.usedFallback;
      } catch (err) {
        if (stale || gen !== micGeneration) return;
        const classified = classifyMicError(err);
        teardownMicChannel(classified.status, classified.message);
        return;
      }

      if (stale || gen !== micGeneration || !micRt.enabled || !activeStt) {
        stopMediaStreamSafe(micStream);
        if (!stale && !micRt.enabled) {
          onMicStatus?.("muted");
        }
        return;
      }

      const primaryTrack = micStream.getAudioTracks()[0];
      const trackSettingsId = normalizeMicDeviceId(
        primaryTrack?.getSettings?.()?.deviceId ?? null,
      );
      const trackLabel = primaryTrack?.label?.trim() || null;

      activeMicDeviceId =
        trackSettingsId ?? (usedFallback ? null : selectedMicDeviceId);
      activeMicLabel = trackLabel;
      micUsingFallback = usedFallback;
      if (!usedFallback && selectedMicDeviceId && trackLabel) {
        lastKnownSelectedMicLabel = trackLabel;
      }

      micRt.stream = micStream;
      micRt.startedAtMs = Date.now();
      for (const track of micStream.getAudioTracks()) {
        track.enabled = true;
        track.addEventListener(
          "ended",
          () => {
            if (stale || micRt.stream !== micStream) return;
            const droppedLabel =
              track.label?.trim() ||
              activeMicLabel ||
              lastKnownSelectedMicLabel;
            teardownChannelTransport(micRt);
            onMicMediaStream?.(null);
            stopMediaStreamSafe(micRt.stream);
            micRt.stream = null;
            micRt.startedAtMs = null;
            if (micRt.enabled && !isSessionIdle()) {
              emitAudioRecovery(
                droppedLabel
                  ? `Reconnecting microphone after ${droppedLabel} disconnected…`
                  : "Reconnecting microphone…",
                droppedLabel,
              );
              scheduleMicRecovery("ended", droppedLabel);
            }
          },
          { once: true },
        );
      }

      onMicMediaStream?.(micStream);
      onMicStatus?.("active");

      const droppedLabel =
        options?.disconnectedLabel ??
        (usedFallback ? lastKnownSelectedMicLabel : null);
      if (usedFallback) {
        emitAudioRecovery(
          droppedLabel
            ? `Switched automatically after ${droppedLabel} disconnected`
            : "Switched to default microphone after saved device disconnected",
          droppedLabel,
        );
      } else if (droppedLabel) {
        emitAudioRecovery(
          `Switched automatically after ${droppedLabel} disconnected`,
          droppedLabel,
        );
      } else if (currentState !== "paused") {
        emitAudioRecovery(null, null);
      }

      try {
        await openChannelTransport(micRt, activeStt, micStream);
      } catch (err) {
        if (stale || gen !== micGeneration) return;
        const msg = scrubSecrets(
          err instanceof Error ? err.message : String(err),
        );
        console.error("Failed to open mic STT transport:", msg);
        teardownMicChannel(
          "unavailable",
          "Could not start microphone transcription — system audio continues.",
        );
      }
    })();

    micStartingPromise = run;
    try {
      await run;
    } finally {
      if (micStartingPromise === run) {
        micStartingPromise = null;
      }
    }
  }

  async function captureSystemMediaStream(): Promise<MediaStream> {
    const media = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
    });
    media.getVideoTracks().forEach((track) => track.stop());
    if (media.getAudioTracks().length === 0) {
      media.getTracks().forEach((t) => t.stop());
      throw new Error("No system audio track available");
    }
    return media;
  }

  function bindSystemMediaStream(media: MediaStream) {
    systemRt.stream = media;
    systemRt.startedAtMs = Date.now();
    for (const track of media.getAudioTracks()) {
      track.enabled = systemRt.enabled;
      track.addEventListener(
        "ended",
        () => {
          if (stale || systemRt.stream !== media) return;
          clearReconnectTimer();
          teardownChannelTransport(systemRt);
          teardownSystemMediaStream();
          setState("paused");
          emitAudioRecovery(
            "System audio paused — click Reconnect to resume.",
            null,
          );
        },
        { once: true },
      );
    }
    onMediaStream?.(media);
  }

  async function reconnectAudio(): Promise<void> {
    if (stale) return;
    if (audioReconnectPromise) return audioReconnectPromise;

    const run = (async () => {
      clearReconnectTimer();
      clearMicRecoveryTimer();
      reconnectAttempt = 0;
      setState("reconnecting");

      // Refresh BYOK STT config in case keys/settings were updated.
      let stt = activeStt;
      try {
        clearByokCache();
        const cfg = await getByok();
        stt = resolveSttConfig(cfg);
        activeStt = stt;
      } catch (err) {
        if (stale) return;
        const msg = scrubSecrets(
          err instanceof Error ? err.message : String(err),
        );
        onError(msg || "Configure your transcription API key in Settings.");
        setState(hasLiveAudioTrack(systemRt.stream) ? "live" : "paused");
        return;
      }

      if (stale || !stt) return;

      // Re-acquire system audio if its stream/track ended.
      if (!hasLiveAudioTrack(systemRt.stream)) {
        teardownChannelTransport(systemRt);
        teardownSystemMediaStream();
        try {
          const media = await captureSystemMediaStream();
          if (stale) {
            media.getTracks().forEach((t) => t.stop());
            return;
          }
          bindSystemMediaStream(media);
        } catch (error) {
          if (stale) return;
          const msg = scrubSecrets(
            error instanceof Error ? error.message : String(error),
          );
          const isWin =
            typeof window !== "undefined" &&
            window.electronAPI?.platform === "win32";
          const hint = isElectron
            ? isWin
              ? "Ensure audio playback is active and Sound permissions are enabled in Windows Settings, then try again."
              : "Grant Screen Recording permission in System Settings, then try again."
            : 'Pick the tab or window playing audio and enable "Share audio".';
          onError(`Could not reconnect system audio. ${hint} (${msg})`);
          setState("paused");
          emitAudioRecovery(
            "System audio paused — click Reconnect to resume.",
            null,
          );
          return;
        }
      }

      // Re-open system STT transport on the active system stream.
      teardownChannelTransport(systemRt);
      try {
        await openChannelTransport(systemRt, stt, systemRt.stream!);
      } catch (e) {
        if (stale) return;
        const msg = scrubSecrets(e instanceof Error ? e.message : String(e));
        onError(
          msg ||
            "Failed to reconnect to transcription service. Please try again.",
        );
        setState("paused");
        return;
      }

      // Re-acquire microphone stream and transport if enabled.
      if (micRt.enabled) {
        await startMicCapture({ forceReacquire: true });
      } else {
        emitAudioRecovery(null, null);
      }
    })();

    audioReconnectPromise = run;
    try {
      await run;
    } finally {
      if (audioReconnectPromise === run) {
        audioReconnectPromise = null;
      }
    }
  }

  async function reconnectLive(reason: string) {
    if (stale || !systemRt.stream) return;
    const media = systemRt.stream;
    setState("reconnecting");
    try {
      clearByokCache();
      const cfg = await getByok();
      const stt = resolveSttConfig(cfg);
      if (stale) return;
      activeStt = stt;
      await openChannelTransport(systemRt, stt, media);
      if (
        !stale &&
        micRt.enabled &&
        micRt.stream &&
        !isChannelTransportConnected(micRt)
      ) {
        clearMicReconnectTimer();
        const micMedia = micRt.stream;
        try {
          await openChannelTransport(micRt, stt, micMedia);
        } catch (micErr) {
          console.error(
            "Mic STT reconnect failed:",
            scrubSecrets(
              micErr instanceof Error ? micErr.message : String(micErr),
            ),
          );
          if (!stale && micRt.enabled && micRt.stream === micMedia) {
            scheduleMicReconnect(
              "mic_reconnect_failed",
              "Could not reconnect microphone transcription — system audio continues.",
            );
          }
        }
      }
    } catch (e) {
      console.error(
        "STT reconnect failed:",
        scrubSecrets(e instanceof Error ? e.message : String(e)),
      );
      if (stale) return;
      scheduleReconnect(reason, e);
    }
  }

  const handle: DeepgramSessionHandle = {
    stop,
    resetText() {
      finalizedText = "";
      systemRt.interimId = null;
      micRt.interimId = null;
      onInterimText?.("");
    },
    setSystemEnabled(enabled: boolean) {
      systemRt.enabled = enabled;
      if (systemRt.stream) {
        for (const track of systemRt.stream.getAudioTracks()) {
          track.enabled = enabled;
        }
      }
      if (!enabled) {
        clearDeepgramGraceTimer();
        systemRt.interimId = null;
        onInterimText?.("");
        onSpeechActivity?.(false);
      }
    },
    async setMicEnabled(enabled: boolean) {
      micRt.enabled = enabled;
      if (!enabled) {
        clearMicReconnectTimer();
        clearMicRecoveryTimer();
        micGeneration++;
        teardownMicChannel("muted");
        return;
      }
      if (stale || !activeStt || currentState === "idle") return;
      await startMicCapture();
    },
    reconnectAudio,
    async setMicDeviceId(deviceId: string | null) {
      selectedMicDeviceId = normalizeMicDeviceId(deviceId);
      lastKnownSelectedMicLabel = null;
      micUsingFallback = false;
      clearMicRecoveryTimer();
      if (stale || !micRt.enabled || !activeStt || currentState === "idle") {
        return;
      }
      await startMicCapture({ forceReacquire: true });
    },
    setPauseTimingPreset(preset: PauseTimingPresetId) {
      const normalized = normalizePauseTimingPreset(preset);
      currentPauseTimingPreset = normalized;
      systemRt.openAiRt?.updatePauseTimingPreset(normalized);
      micRt.openAiRt?.updatePauseTimingPreset(normalized);
      if (
        deepgramGraceTimer !== null &&
        computeDeepgramGraceHoldMs(connectedDeepgramPreset, normalized) <= 0
      ) {
        clearDeepgramGraceTimer();
        if (!stale && systemRt.enabled) {
          onSpeechActivity?.(false);
          onUtteranceEnd?.();
        }
      }
    },
  };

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

  // 2. Capture system audio loopback (Interviewer channel).
  let media: MediaStream;
  try {
    media = await captureSystemMediaStream();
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
  bindSystemMediaStream(media);
  attachDeviceChangeListener();

  // 3. Open primary system STT transport.
  setState("connecting");
  try {
    await openChannelTransport(systemRt, initialStt, media);
  } catch (e) {
    const msg = scrubSecrets(e instanceof Error ? e.message : String(e));
    console.error("Failed to start STT session:", msg);
    onError(
      msg || "Failed to connect to transcription service. Please try again.",
    );
    const code = classifyErrorCode(e);
    teardown(code === "rate_limited" ? "rate_limited" : "error", code);
    return handle;
  }

  // 4. Open optional candidate microphone channel (non-blocking if denied/unavailable).
  if (micRt.enabled) {
    void startMicCapture();
  } else {
    onMicStatus?.("muted");
  }

  return handle;
}
