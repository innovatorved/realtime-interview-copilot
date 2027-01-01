"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useOptionalInterviewContext } from "@/components/InterviewContextProvider";
import { classifyErrorCode, scrubSecrets } from "@/lib/api-errors";
import {
  getByok,
  resolveSttConfig,
  type ResolvedSttConfig,
} from "@/lib/byok-local";
import {
  acquireMicStreamWithFallback,
  loadSelectedMicDeviceId,
} from "@/lib/transcription/audioDevices";
import {
  closeDeepgramLive,
  connectDeepgramLiveFromByok,
  isDeepgramResultsMessage,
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
  transcribeAudioBlob,
  type OpenAiRealtimeSttHandle,
} from "@/lib/transcription/openaiRealtimeStt";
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
import { createLevelMeter, type LevelMeterHandle } from "./mic/levelMeter";
import { tryStartMediaRecorder } from "./mic/mimePicker";

type AskMicState =
  | "idle"
  | "fetching-key"
  | "connecting"
  | "recording"
  | "stopping";

async function fetchAskMicStt(): Promise<ResolvedSttConfig> {
  const cfg = await getByok();
  const resolved = resolveSttConfig(cfg);
  if (!resolved) {
    throw new Error(
      "Configure your OpenAI, OpenAI-compatible, or Deepgram Speech-to-Text API key in Settings.",
    );
  }
  return resolved;
}

async function stopMediaRecorderWithTimeout(
  recorder: MediaRecorder | null,
  timeoutMs: number,
): Promise<void> {
  if (!recorder || recorder.state === "inactive") return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    recorder.addEventListener("stop", finish, { once: true });
    try {
      recorder.stop();
    } catch {
      finish();
    }
  });
}

interface UseAskMicOptions {
  /**
   * Called every time the in-progress transcript changes (interim + finals
   * concatenated). The consumer can mirror this into a text input live so
   * the user sees their words appear as they speak.
   */
  onTranscript?: (text: string) => void;
  /**
   * Called once when the mic recording is stopped via `stop()` (NOT
   * `cancel()`), with the final concatenated transcript. The consumer
   * typically auto-submits this. Won't fire if the transcript is empty.
   */
  onFinal?: (finalText: string) => void;
}

interface UseAskMicReturn {
  state: AskMicState;
  /** True for any non-idle state. Convenient for disabling other buttons. */
  isActive: boolean;
  /** Last error string, or null. Cleared on every fresh `start()`. */
  error: string | null;
  /** Live transcript text (finals + the most recent interim chunk). */
  transcript: string;
  /** Current input audio level in [0, 1]. */
  level: number;
  start: () => Promise<void>;
  /** Stop recording, flush trailing final transcript, fire `onFinal`, and return text. */
  stop: () => Promise<string>;
  /** Hard-cancel recording without firing `onFinal`. */
  cancel: () => Promise<void>;
}

/**
 * Realtime-mic transcription for the Ask AI input using local BYOK credentials
 * (OpenAI Realtime WS, OpenAI-compatible `/audio/transcriptions`, or Deepgram WS).
 */
export function useAskMic(options: UseAskMicOptions = {}): UseAskMicReturn {
  const { onTranscript, onFinal } = options;

  const [state, setState] = useState<AskMicState>("idle");
  const stateRef = useRef<AskMicState>(state);
  stateRef.current = state;
  const [error, setError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string>("");
  const [level, setLevel] = useState<number>(0);

  const onTranscriptRef = useRef(onTranscript);
  const onFinalRef = useRef(onFinal);
  useEffect(() => {
    onTranscriptRef.current = onTranscript;
    onFinalRef.current = onFinal;
  }, [onTranscript, onFinal]);

  const deepgramConnRef = useRef<DeepgramLiveConnection | null>(null);
  const openAiRtRef = useRef<OpenAiRealtimeSttHandle | null>(null);
  const openAiPcmRef = useRef<OpenAiAudioPcmHandle | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordedMimeRef = useRef<string>("audio/webm");
  const uploadAbortRef = useRef<AbortController | null>(null);

  const interviewCtx = useOptionalInterviewContext();
  const vocabularyProfileRef = useRef<VocabularyProfileInput | null>(null);
  vocabularyProfileRef.current = interviewCtx
    ? {
        company: interviewCtx.company,
        interviewNotes: interviewCtx.interviewNotes,
        jobDescription: interviewCtx.jobDescription,
        resumeText: interviewCtx.resumeText,
      }
    : null;

  const activeSttRef = useRef<ResolvedSttConfig | null>(null);
  const activeOpenAiPromptRef = useRef<string | undefined>(undefined);
  const recordingStartedAtRef = useRef<number | null>(null);
  const telemetryReportedRef = useRef<boolean>(false);

  const levelMeterRef = useRef<LevelMeterHandle | null>(null);
  if (levelMeterRef.current === null) {
    levelMeterRef.current = createLevelMeter();
  }

  const stopLevelMeter = useCallback(() => {
    levelMeterRef.current?.stop();
    setLevel(0);
  }, []);

  const startLevelMeter = useCallback((media: MediaStream) => {
    levelMeterRef.current?.start(media, setLevel);
  }, []);

  const finalTextRef = useRef<string>("");
  const interimTextRef = useRef<string>("");
  const sessionIdRef = useRef<number>(0);

  const reportMicTelemetry = useCallback(
    (
      status: "ok" | "error" | "rate_limited" = "ok",
      errorCode: string | null = null,
    ) => {
      if (
        telemetryReportedRef.current ||
        !activeSttRef.current ||
        recordingStartedAtRef.current === null
      ) {
        return;
      }
      telemetryReportedRef.current = true;
      reportSttUsageTelemetry({
        action: "ask_mic",
        stt: activeSttRef.current,
        startedAtMs: recordingStartedAtRef.current,
        status,
        errorCode,
        surface:
          typeof window !== "undefined" && window.electronAPI
            ? "electron"
            : "web",
      });
    },
    [],
  );

  const teardown = useCallback(() => {
    stopLevelMeter();
    if (uploadAbortRef.current) {
      uploadAbortRef.current.abort();
      uploadAbortRef.current = null;
    }
    stopMediaRecorderSafe(mediaRecorderRef.current);
    mediaRecorderRef.current = null;
    if (openAiPcmRef.current) {
      openAiPcmRef.current.stop();
      openAiPcmRef.current = null;
    }
    if (openAiRtRef.current) {
      openAiRtRef.current.close();
      openAiRtRef.current = null;
    }
    if (deepgramConnRef.current) {
      closeDeepgramLive(deepgramConnRef.current);
      deepgramConnRef.current = null;
    }
    stopMediaStreamSafe(mediaStreamRef.current);
    mediaStreamRef.current = null;
    recordedChunksRef.current = [];
  }, [stopLevelMeter]);

  const composeText = useCallback((): string => {
    const finals = finalTextRef.current.trim();
    const interim = interimTextRef.current.trim();
    if (finals && interim) return `${finals} ${interim}`;
    return finals || interim;
  }, []);

  const startRecorderOrFail = useCallback(
    (
      media: MediaStream,
      timesliceMs: number,
      reportTelemetryOnFailure: boolean,
    ): MediaRecorder | null => {
      const startResult = tryStartMediaRecorder(
        media,
        timesliceMs,
        (candidate, err) => {
          console.warn(
            "[useAskMic] MediaRecorder rejected mimeType",
            candidate ?? "(default)",
            "—",
            err instanceof Error ? err.message : err,
          );
        },
      );
      if (!startResult) {
        setError(
          "Browser cannot start the microphone recorder. Try restarting the app.",
        );
        if (reportTelemetryOnFailure) {
          reportMicTelemetry("error", "recorder_start_failed");
        }
        teardown();
        setState("idle");
        return null;
      }
      return startResult.recorder;
    },
    [reportMicTelemetry, teardown],
  );

  const handleSocketError = useCallback(
    (err: unknown, errorMessage?: string) => {
      const code = classifyErrorCode(err);
      reportMicTelemetry(
        code === "rate_limited" ? "rate_limited" : "error",
        code,
      );
      setError(errorMessage || "Transcription connection error. Try again.");
      teardown();
      setState("idle");
    },
    [reportMicTelemetry, teardown],
  );

  const handleSocketClose = useCallback(
    (thisSession: number) => {
      if (sessionIdRef.current !== thisSession) return;
      const wasRecording =
        stateRef.current === "recording" || stateRef.current === "connecting";
      if (wasRecording) {
        reportMicTelemetry("error", "websocket_error");
        setError("Transcription connection closed unexpectedly. Try again.");
      }
      teardown();
      setState("idle");
    },
    [reportMicTelemetry, teardown],
  );

  const start = useCallback(async () => {
    teardown();
    finalTextRef.current = "";
    interimTextRef.current = "";
    activeSttRef.current = null;
    recordingStartedAtRef.current = null;
    telemetryReportedRef.current = false;
    setTranscript("");
    setError(null);
    setLevel(0);

    const thisSession = ++sessionIdRef.current;
    const isStale = () => sessionIdRef.current !== thisSession;

    setState("fetching-key");

    const savedMicDeviceId = loadSelectedMicDeviceId();
    const mediaPromise =
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function"
        ? acquireMicStreamWithFallback(savedMicDeviceId).then((r) => r.stream)
        : Promise.reject(
            new Error("Microphone access is not supported in this browser."),
          );

    const [mediaResult, sttResult] = await Promise.allSettled([
      mediaPromise,
      fetchAskMicStt(),
    ]);

    if (mediaResult.status === "rejected") {
      const err = mediaResult.reason;
      const msg = scrubSecrets(
        err instanceof Error ? err.message : String(err),
      );
      const isPermission =
        err instanceof Error &&
        (err.name === "NotAllowedError" || err.name === "SecurityError");
      const isWin =
        typeof navigator !== "undefined" &&
        /win/i.test(navigator.userAgent || navigator.platform || "");
      setError(
        isPermission
          ? isWin
            ? "Microphone permission denied. Allow mic access in Windows Settings → Privacy & security → Microphone, then try again."
            : "Microphone permission denied. Allow mic access in System Settings → Privacy & Security → Microphone, then try again."
          : `Could not access microphone: ${msg}`,
      );
      setState("idle");
      return;
    }
    const media = mediaResult.value;
    if (isStale()) {
      media.getTracks().forEach((t) => {
        t.stop();
      });
      return;
    }
    mediaStreamRef.current = media;

    if (sttResult.status === "rejected") {
      const msg = scrubSecrets(
        sttResult.reason instanceof Error
          ? sttResult.reason.message
          : String(sttResult.reason),
      );
      setError(msg || "Could not load transcription settings.");
      teardown();
      setState("idle");
      return;
    }
    const stt = sttResult.value;
    activeSttRef.current = stt;
    const vocabularyTerms = resolveSttVocabulary({
      customVocabulary: stt.customVocabulary,
      autoExtractVocabulary: stt.autoExtractVocabulary,
      profile: vocabularyProfileRef.current,
    });
    const openAiPrompt = formatOpenAiSttPrompt(vocabularyTerms);
    activeOpenAiPromptRef.current = openAiPrompt;
    startLevelMeter(media);

    if (isStale()) {
      teardown();
      return;
    }

    setState("connecting");

    // Branch 1: Deepgram BYOK WS
    if (stt.provider === "deepgram") {
      let conn: DeepgramLiveConnection;
      try {
        conn = await connectDeepgramLiveFromByok({
          baseUrl: stt.baseUrl,
          token: stt.token,
          model: stt.model,
          language: stt.language,
          pipeline: "mic",
          vocabularyTerms,
        });
      } catch (connectErr) {
        console.error(
          "[useAskMic] Deepgram connect failed:",
          scrubSecrets(
            connectErr instanceof Error
              ? connectErr.message
              : String(connectErr),
          ),
        );
        setError("Could not connect to Deepgram. Check your key in Settings.");
        teardown();
        setState("idle");
        return;
      }
      if (isStale()) {
        closeDeepgramLive(conn);
        return;
      }
      deepgramConnRef.current = conn;

      conn.on("open", () => {
        if (isStale()) {
          closeDeepgramLive(conn);
          return;
        }
        recordingStartedAtRef.current = Date.now();
        setState("recording");

        const mic = startRecorderOrFail(media, 250, true);
        if (!mic) return;
        mediaRecorderRef.current = mic;
        mic.ondataavailable = (e) => {
          if (isStale() || !deepgramConnRef.current) return;
          if (e.data.size > 0) {
            try {
              deepgramConnRef.current.sendMedia(e.data);
            } catch (sendErr) {
              console.warn("[useAskMic] WS send failed:", sendErr);
            }
          }
        };
      });

      conn.on("error", (err) => {
        console.error(
          "[useAskMic] Deepgram WS error:",
          scrubSecrets(err instanceof Error ? err.message : String(err)),
        );
        if (deepgramConnRef.current !== conn) return;
        handleSocketError(err);
      });

      conn.on("close", () => {
        if (deepgramConnRef.current !== conn) return;
        handleSocketClose(thisSession);
      });

      conn.on("message", (data: unknown) => {
        if (isStale() || !isDeepgramResultsMessage(data)) return;
        const isFinal = !!data.is_final;
        const caption = extractDeepgramTranscript(data);
        if (!caption) return;

        if (isFinal) {
          finalTextRef.current = finalTextRef.current
            ? `${finalTextRef.current} ${caption}`
            : caption;
          interimTextRef.current = "";
        } else {
          interimTextRef.current = caption;
        }

        const composed = composeText();
        setTranscript(composed);
        onTranscriptRef.current?.(composed);
      });

      startDeepgramLiveConnection(conn);
      return;
    }

    // Branch 2: OpenAI Realtime STT (api.openai.com, excluding batch-only gpt-transcribe)
    if (shouldUseOpenAiRealtimeStt(stt)) {
      const rt = startOpenAiRealtimeStt({
        token: stt.token,
        model: stt.model,
        language: stt.language,
        prompt: openAiPrompt,
        autoCommitOnSilence: true,
        onOpen: () => {
          if (isStale() || openAiRtRef.current !== rt) {
            rt.close();
            return;
          }
          recordingStartedAtRef.current = Date.now();
          setState("recording");
          void startOpenAiAudioPcm(media, (base64Chunk, rms) => {
            if (isStale() || openAiRtRef.current !== rt) return;
            rt.appendAudio(base64Chunk, rms);
          })
            .then((pcm) => {
              if (isStale() || openAiRtRef.current !== rt) {
                pcm.stop();
                return;
              }
              openAiPcmRef.current = pcm;
            })
            .catch((pcmErr) => {
              if (isStale()) return;
              const msg = scrubSecrets(
                pcmErr instanceof Error ? pcmErr.message : String(pcmErr),
              );
              reportMicTelemetry("error", classifyErrorCode(pcmErr));
              setError(`Audio capture failed: ${msg}`);
              teardown();
              setState("idle");
            });
        },
        onInterim: (text) => {
          if (isStale() || openAiRtRef.current !== rt) return;
          interimTextRef.current = text;
          const composed = composeText();
          setTranscript(composed);
          onTranscriptRef.current?.(composed);
        },
        onFinal: (text) => {
          if (isStale() || openAiRtRef.current !== rt) return;
          finalTextRef.current = finalTextRef.current
            ? `${finalTextRef.current} ${text}`
            : text;
          interimTextRef.current = "";
          const composed = composeText();
          setTranscript(composed);
          onTranscriptRef.current?.(composed);
        },
        onError: (err) => {
          if (openAiRtRef.current !== rt) return;
          const msg = scrubSecrets(err.message);
          console.error("[useAskMic] OpenAI Realtime STT error:", msg);
          handleSocketError(err, msg);
        },
        onClose: () => {
          if (openAiRtRef.current !== rt) return;
          handleSocketClose(thisSession);
        },
      });
      openAiRtRef.current = rt;
      return;
    }

    // Branch 3: OpenAI-compatible HTTP `/audio/transcriptions` (single blob on stop)
    recordedChunksRef.current = [];
    const mic = startRecorderOrFail(media, 1000, false);
    if (!mic) return;
    mediaRecorderRef.current = mic;
    recordedMimeRef.current = mic.mimeType || "audio/webm";
    mic.ondataavailable = (e) => {
      if (!isStale() && e.data.size > 0) {
        recordedChunksRef.current.push(e.data);
      }
    };
    recordingStartedAtRef.current = Date.now();
    setState("recording");
  }, [
    teardown,
    composeText,
    startLevelMeter,
    reportMicTelemetry,
    startRecorderOrFail,
    handleSocketError,
    handleSocketClose,
  ]);

  const waitForTrailingFinal = useCallback(
    async (
      maxMs: number,
      forceWait = false,
      isStillStopping?: () => boolean,
    ): Promise<void> => {
      const hadInterim = interimTextRef.current.length > 0;
      if (!hadInterim && !forceWait) return;
      const finalsBefore = finalTextRef.current;
      const startTs = Date.now();
      await new Promise<void>((resolve) => {
        const id = setInterval(() => {
          const elapsed = Date.now() - startTs;
          const finalsChanged = finalTextRef.current !== finalsBefore;
          const aborted = isStillStopping ? !isStillStopping() : false;
          if (finalsChanged || aborted || elapsed >= maxMs) {
            clearInterval(id);
            resolve();
          }
        }, 50);
      });
    },
    [],
  );

  const stop = useCallback(async (): Promise<string> => {
    if (stateRef.current === "idle" || stateRef.current === "stopping") {
      return "";
    }
    const stoppingSession = sessionIdRef.current;
    const isStillStopping = () => sessionIdRef.current === stoppingSession;
    setState("stopping");

    const stt = activeSttRef.current;

    // OpenAI-compatible HTTP (or batch-only gpt-transcribe) single-blob upload on stop
    if (stt && stt.provider === "openai" && !shouldUseOpenAiRealtimeStt(stt)) {
      const mic = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      await stopMediaRecorderWithTimeout(mic, 400);
      if (!isStillStopping()) return "";
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => {
          t.stop();
        });
        mediaStreamRef.current = null;
      }
      stopLevelMeter();

      const chunks = recordedChunksRef.current;
      recordedChunksRef.current = [];
      let text = "";
      if (chunks.length > 0) {
        const blob = new Blob(chunks, {
          type: recordedMimeRef.current || "audio/webm",
        });
        if (blob.size > 0) {
          const ac = new AbortController();
          uploadAbortRef.current = ac;
          try {
            text = await transcribeAudioBlob({
              baseUrl: stt.baseUrl,
              apiKey: stt.token,
              model: stt.model,
              language: stt.language,
              prompt: activeOpenAiPromptRef.current,
              blob,
              signal: ac.signal,
            });
            reportMicTelemetry("ok", null);
          } catch (err) {
            if (
              isStillStopping() &&
              !(err instanceof Error && err.name === "AbortError")
            ) {
              const code = classifyErrorCode(err);
              reportMicTelemetry(
                code === "rate_limited" ? "rate_limited" : "error",
                code,
              );
              setError(
                scrubSecrets(
                  err instanceof Error
                    ? err.message
                    : "Failed to transcribe recording.",
                ),
              );
            }
          } finally {
            if (uploadAbortRef.current === ac) {
              uploadAbortRef.current = null;
            }
          }
        } else {
          reportMicTelemetry("ok", null);
        }
      } else {
        reportMicTelemetry("ok", null);
      }

      if (!isStillStopping()) return "";
      if (text) {
        finalTextRef.current = text;
        interimTextRef.current = "";
        setTranscript(text);
        onTranscriptRef.current?.(text);
      }
      sessionIdRef.current++;
      setState("idle");
      if (text) onFinalRef.current?.(text);
      return text;
    }

    // OpenAI Realtime WS stop: flush PCM, commitBuffer(), wait briefly for final
    if (stt && shouldUseOpenAiRealtimeStt(stt)) {
      if (openAiPcmRef.current) {
        openAiPcmRef.current.stop();
        openAiPcmRef.current = null;
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => {
          t.stop();
        });
        mediaStreamRef.current = null;
      }
      if (openAiRtRef.current) {
        openAiRtRef.current.commitBuffer();
        await waitForTrailingFinal(600, true, isStillStopping);
        if (!isStillStopping()) return "";
        openAiRtRef.current?.close();
        openAiRtRef.current = null;
      }
      stopLevelMeter();
      reportMicTelemetry("ok", null);

      const finalText = composeText().trim();
      sessionIdRef.current++;
      setState("idle");
      if (finalText) onFinalRef.current?.(finalText);
      return finalText;
    }

    // Deepgram WS stop
    const rec = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    await stopMediaRecorderWithTimeout(rec, 250);
    if (!isStillStopping()) return "";
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => {
        t.stop();
      });
      mediaStreamRef.current = null;
    }

    await waitForTrailingFinal(250, true, isStillStopping);
    if (!isStillStopping()) return "";

    stopLevelMeter();
    if (deepgramConnRef.current) {
      closeDeepgramLive(deepgramConnRef.current);
      deepgramConnRef.current = null;
    }
    reportMicTelemetry("ok", null);

    const finalText = composeText().trim();
    sessionIdRef.current++;
    setState("idle");
    if (finalText) onFinalRef.current?.(finalText);
    return finalText;
  }, [composeText, reportMicTelemetry, stopLevelMeter, waitForTrailingFinal]);

  const cancel = useCallback(async (): Promise<void> => {
    if (stateRef.current === "idle") return;
    sessionIdRef.current++;
    teardown();
    finalTextRef.current = "";
    interimTextRef.current = "";
    setTranscript("");
    setState("idle");
  }, [teardown]);

  useEffect(() => {
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- invalidate in-flight async on unmount
      sessionIdRef.current++;
      teardown();
    };
  }, [teardown]);

  return {
    state,
    isActive: state !== "idle",
    error,
    transcript,
    level,
    start,
    stop,
    cancel,
  };
}
