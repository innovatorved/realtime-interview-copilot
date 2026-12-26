"use client";

/** Owns the single-shot Copilot/Summarizer completion flow and hands-free
 *  auto-answer VAD trigger for both full and compact Copilot surfaces,
 *  using direct BYOK streaming + 3-tier rolling memory. */

import { createAiObservabilityId } from "@/lib/ai-observability";
import { trackAnalyticsEvent, trackAnalyticsException } from "@/lib/analytics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import {
  useTranscriptionActions,
  useTranscriptionData,
  useTranscriptionSession,
} from "@/components/TranscriptionContext";
import {
  classifyErrorCode,
  humanizeError,
  humanizeHttpStatus,
  scrubSecrets,
} from "@/lib/api-errors";
import { getByok, safeHost } from "@/lib/byok-local";
import {
  buildSmartCopilotMessages,
  COMPACT_CONTEXT_TOKENS,
  countFinalizedPrefix,
  extractAutoAnswerQuestion,
  extractFocusQuestion,
  isContextLengthError,
  isSameInterviewQuestion,
} from "@/lib/interview-memory";
import { streamChatCompletion } from "@/lib/openai-stream";
import {
  COPILOT_SYSTEM_PROMPT_KEY,
  readPrompt,
  readResponsePreferences,
  SUMMARIZER_SYSTEM_PROMPT_KEY,
} from "@/lib/prompt-storage";
import { reportUsageTelemetry } from "@/lib/session-tracking";
import { createStreamFlusher } from "@/lib/stream-flush";
import { FLAGS } from "@/lib/types";

interface UseCopilotSubmitArgs {
  flag: FLAGS;
  bg: string;
  /** Read-at-submit transcript accessor — keeps `submit` referentially
   *  stable across interim transcription updates. */
  getTranscribedText: () => string;
  surface?: "full" | "compact";
  /** Fired right as a completion begins (after input validation). */
  onStart?: (runFlag: FLAGS) => void;
}

export type CopilotErrorKind = "no-input" | "generic" | null;

export interface CopilotSubmitHandle {
  setCompletion: React.Dispatch<React.SetStateAction<string>>;
  isLoading: boolean;
  activeFlag: FLAGS | null;
  error: Error | null;
  errorKind: CopilotErrorKind;
  setError: (err: Error | null, kind?: CopilotErrorKind) => void;
  generate: (runFlag: FLAGS, explicitQuestion?: string) => Promise<void>;
  submit: (e: React.SubmitEvent<HTMLFormElement>) => Promise<void>;
  submitQuestion: (questionText: string, runFlag?: FLAGS) => Promise<void>;
  stop: (e?: React.MouseEvent<HTMLButtonElement>) => void;
  regenerate: () => Promise<void>;
  canRegenerate: boolean;
}

function makeTurnId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `turn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function useCopilotSubmit({
  flag,
  bg,
  getTranscribedText,
  surface = "full",
  onStart,
}: UseCopilotSubmitArgs): CopilotSubmitHandle {
  const {
    setCompletion,
    aiSessionId,
    turns,
    autoAnswer,
    setAutoAnswerStatus,
    setFocusedQuestion,
    pushCompletedTurn,
  } = useCopilotSession();
  const { transcribedText, transcriptionSegments, answerCursorIndex } =
    useTranscriptionData();
  const { sessionState, errorMessage: transcriptionError } =
    useTranscriptionSession();
  const { markAnsweredUpTo } = useTranscriptionActions();

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [activeFlag, setActiveFlag] = useState<FLAGS | null>(null);
  const [error, setErrorState] = useState<Error | null>(null);
  const [errorKind, setErrorKind] = useState<CopilotErrorKind>(null);
  const [canRegenerate, setCanRegenerate] = useState(false);

  const setError = useCallback((err: Error | null, kind?: CopilotErrorKind) => {
    setErrorState(err);
    setErrorKind(err ? (kind ?? "generic") : null);
  }, []);

  const controller = useRef<AbortController | null>(null);
  const lastFailedRef = useRef<{
    flag: FLAGS;
    bg: string;
    prompt: string;
    explicitQuestion?: string;
  } | null>(null);

  const segmentsRef = useRef(transcriptionSegments);
  segmentsRef.current = transcriptionSegments;
  const sessionStateRef = useRef(sessionState);
  sessionStateRef.current = sessionState;
  const cursorRef = useRef(answerCursorIndex);
  cursorRef.current = answerCursorIndex;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const autoAnswerRef = useRef(autoAnswer);
  autoAnswerRef.current = autoAnswer;
  const onStartRef = useRef(onStart);
  onStartRef.current = onStart;

  const stop = useCallback(
    (e?: React.MouseEvent<HTMLButtonElement>) => {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.blur();
      }
      if (controller.current) {
        controller.current.abort();
        controller.current = null;
        setIsLoading(false);
        setActiveFlag(null);
        setAutoAnswerStatus(autoAnswerRef.current ? "listening" : "off");
      }
    },
    [setAutoAnswerStatus],
  );

  useEffect(() => {
    return () => {
      if (controller.current) {
        controller.current.abort();
        controller.current = null;
      }
    };
  }, []);

  // Auto-clear empty-transcript warnings once new speech arrives.
  useEffect(() => {
    if (errorKind !== "no-input") return;
    const hasTranscript =
      transcribedText.trim().length > 0 ||
      transcriptionSegments.some((s) => Boolean(s.text?.trim()));
    if (hasTranscript) {
      setError(null);
    }
  }, [errorKind, setError, transcribedText, transcriptionSegments]);

  // Clear empty-transcript warnings when a transcription/audio permission error
  // appears so the underlying STT error stays visible.
  useEffect(() => {
    if (errorKind === "no-input" && transcriptionError) {
      setError(null);
    }
  }, [errorKind, setError, transcriptionError]);

  // Keep empty-transcript copy in sync if the user starts or stops listening
  // while the warning banner is open.
  useEffect(() => {
    if (errorKind !== "no-input") return;
    const nextMessage = humanizeHttpStatus(0, {
      kind: "no-input",
      isListening: sessionState === "live",
    });
    setErrorState((prev) =>
      prev && prev.message === nextMessage ? prev : new Error(nextMessage),
    );
  }, [errorKind, sessionState]);

  const runCompletion = useCallback(
    async (
      runFlag: FLAGS,
      runBg: string,
      fallbackPrompt: string,
      explicitQuestion?: string,
    ) => {
      if (controller.current) return;

      const segmentsSnapshot = segmentsRef.current;
      const cursorSnapshot = cursorRef.current;
      const isSummarizer = runFlag === FLAGS.SUMMARIZER;
      const hasTranscriptSegments = segmentsSnapshot.some((s) =>
        s.text?.trim(),
      );
      const latestFocusFromTranscript = isSummarizer
        ? ""
        : extractFocusQuestion(segmentsSnapshot, cursorSnapshot);
      const focusQuestion = isSummarizer
        ? ""
        : explicitQuestion?.trim() ||
          latestFocusFromTranscript ||
          fallbackPrompt.trim();

      if (isSummarizer) {
        if (!hasTranscriptSegments && !fallbackPrompt.trim()) {
          setCanRegenerate(false);
          setError(
            new Error(
              humanizeHttpStatus(0, {
                kind: "no-input",
                isListening: sessionStateRef.current === "live",
              }),
            ),
            "no-input",
          );
          return;
        }
      } else if (!focusQuestion.trim()) {
        setCanRegenerate(false);
        setError(
          new Error(
            humanizeHttpStatus(0, {
              kind: "no-input",
              isListening: sessionStateRef.current === "live",
            }),
          ),
          "no-input",
        );
        return;
      }

      setError(null);
      setCompletion("");
      setFocusedQuestion(isSummarizer ? "" : focusQuestion);
      setIsLoading(true);
      setActiveFlag(runFlag);
      onStartRef.current?.(runFlag);
      if (autoAnswerRef.current && !isSummarizer) {
        setAutoAnswerStatus("thinking");
      }
      const reqController = new AbortController();
      controller.current = reqController;

      const t0 = performance.now();
      const telemetryFlag = isSummarizer ? "SUMMARIZER" : "COPILOT";
      const promptChars = isSummarizer
        ? fallbackPrompt.trim().length
        : focusQuestion.length;

      trackAnalyticsEvent("completion_generated", {
        mode: isSummarizer ? "summarizer" : "copilot",
        has_context: runBg.length > 0,
        transcription_length: promptChars,
        surface,
      });

      let configuredModel = "";
      let configuredHost = "";
      let configuredProvider: "openai" | "openai_compatible" = "openai";
      let hasConfig = false;
      let acc = "";

      try {
        const cfg = await getByok();
        const o = cfg.openai;
        if (!o?.token || !o.baseUrl || !o.modelName) {
          throw new Error(
            "Configure your OpenAI-compatible API key, base URL, and model in Settings.",
          );
        }

        hasConfig = true;
        configuredModel = o.modelName;
        configuredHost = safeHost(o.baseUrl);
        configuredProvider =
          configuredHost === "api.openai.com" ? "openai" : "openai_compatible";

        const custom = isSummarizer
          ? readPrompt(SUMMARIZER_SYSTEM_PROMPT_KEY) || undefined
          : readPrompt(COPILOT_SYSTEM_PROMPT_KEY) || undefined;
        const responsePreferences = readResponsePreferences();
        const buildMessages = (maxContextTokens?: number) =>
          buildSmartCopilotMessages({
            systemPrompt: custom,
            personaPrompt: runBg,
            segments: segmentsSnapshot,
            turns: turnsRef.current,
            answerCursorIndex: cursorSnapshot,
            explicitQuestion: isSummarizer
              ? hasTranscriptSegments
                ? undefined
                : fallbackPrompt.trim()
              : focusQuestion,
            maxContextTokens,
            flag: isSummarizer ? "summarizer" : "copilot",
            responsePreferences,
          });

        const aiTraceId = createAiObservabilityId("copilot-trace");
        const flusher = createStreamFlusher(() => setCompletion(acc));
        const runStream = (messages: ReturnType<typeof buildMessages>) =>
          streamChatCompletion({
            baseUrl: o.baseUrl,
            apiKey: o.token,
            model: o.modelName,
            messages,
            aiSessionId,
            aiTraceId,
            aiSpanName: isSummarizer
              ? "interview_summary_completion"
              : "copilot_completion",
            signal: reqController.signal,
            maxTokens: o.maxTokens,
            reasoningEffort: o.reasoningEffort,
            onDelta: (delta) => {
              acc += delta;
              flusher.schedule();
            },
          });

        try {
          try {
            await runStream(buildMessages());
          } catch (streamErr) {
            if (acc.length === 0 && isContextLengthError(streamErr)) {
              await runStream(buildMessages(COMPACT_CONTEXT_TOKENS));
            } else {
              throw streamErr;
            }
          }
        } finally {
          flusher.flush();
          flusher.dispose();
        }

        if (acc.trim()) {
          if (isSummarizer) {
            pushCompletedTurn({
              id: makeTurnId(),
              question: "Discussion Summary",
              answer: acc,
              createdAt: Date.now(),
              kind: "summarizer",
            });
          } else {
            if (
              !explicitQuestion ||
              focusQuestion === latestFocusFromTranscript
            ) {
              markAnsweredUpTo(countFinalizedPrefix(segmentsSnapshot));
            }
            pushCompletedTurn({
              id: makeTurnId(),
              question: focusQuestion,
              answer: acc,
              createdAt: Date.now(),
              kind: "copilot",
            });
          }
        }

        reportUsageTelemetry({
          action: "completion",
          flag: telemetryFlag,
          provider: configuredProvider,
          model: configuredModel,
          host: configuredHost || null,
          promptChars,
          responseChars: acc.length,
          durationMs: Math.round(performance.now() - t0),
          status: "ok",
          errorCode: null,
          hasImage: false,
          imageCount: 0,
          surface,
        });

        lastFailedRef.current = null;
        setCanRegenerate(false);
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        const message = scrubSecrets(humanizeError(err, { scope: "byok" }));
        console.error(
          "Stream error:",
          scrubSecrets(err instanceof Error ? err.message : String(err)),
        );
        setError(new Error(message), "generic");
        try {
          const safeErr =
            err instanceof Error
              ? new Error(scrubSecrets(err.message))
              : new Error(message);
          trackAnalyticsException(safeErr);
        } catch {
          /* ignore telemetry failure */
        }

        if (hasConfig) {
          const code = classifyErrorCode(err);
          reportUsageTelemetry({
            action: "completion",
            flag: telemetryFlag,
            provider: configuredProvider,
            model: configuredModel,
            host: configuredHost || null,
            promptChars,
            responseChars: acc.length,
            durationMs: Math.round(performance.now() - t0),
            status: code === "rate_limited" ? "rate_limited" : "error",
            errorCode: code,
            hasImage: false,
            imageCount: 0,
            surface,
          });
        }

        lastFailedRef.current = {
          flag: runFlag,
          bg: runBg,
          prompt: fallbackPrompt,
          explicitQuestion: focusQuestion,
        };
        setCanRegenerate(true);
      } finally {
        if (controller.current === reqController) {
          setIsLoading(false);
          setActiveFlag(null);
          controller.current = null;
          setAutoAnswerStatus(autoAnswerRef.current ? "listening" : "off");
        }
      }
    },
    [
      markAnsweredUpTo,
      pushCompletedTurn,
      setAutoAnswerStatus,
      setCompletion,
      setError,
      setFocusedQuestion,
      surface,
      aiSessionId,
    ],
  );

  const generate = useCallback(
    async (runFlag: FLAGS, explicitQuestion?: string) => {
      await runCompletion(runFlag, bg, getTranscribedText(), explicitQuestion);
    },
    [bg, getTranscribedText, runCompletion],
  );

  const submit = useCallback(
    async (e: React.SubmitEvent<HTMLFormElement>) => {
      e.preventDefault();
      e.stopPropagation();
      await runCompletion(flag, bg, getTranscribedText());
    },
    [bg, flag, runCompletion, getTranscribedText],
  );

  const submitQuestion = useCallback(
    async (questionText: string, runFlag: FLAGS = FLAGS.COPILOT) => {
      const trimmed = questionText.trim();
      if (!trimmed) return;
      await runCompletion(runFlag, bg, trimmed, trimmed);
    },
    [bg, runCompletion],
  );

  const regenerate = useCallback(async () => {
    const last = lastFailedRef.current;
    if (!last) return;
    await runCompletion(last.flag, last.bg, last.prompt, last.explicitQuestion);
  }, [runCompletion]);

  return useMemo(
    () => ({
      setCompletion,
      isLoading,
      activeFlag,
      error,
      errorKind,
      setError,
      generate,
      submit,
      submitQuestion,
      stop,
      regenerate,
      canRegenerate,
    }),
    [
      setCompletion,
      isLoading,
      activeFlag,
      error,
      errorKind,
      setError,
      generate,
      submit,
      submitQuestion,
      stop,
      regenerate,
      canRegenerate,
    ],
  );
}

/**
 * Shared hands-free Auto-Answer VAD trigger for both Copilot and CompactCopilot.
 * Fires `onTrigger(question)` when a new utterance completes with an interview
 * question that wasn't already answered in the last 15 seconds.
 */
export function useAutoAnswer({
  enabled,
  isBusy,
  onTrigger,
}: {
  enabled: boolean;
  isBusy: boolean;
  onTrigger: (question: string) => void;
}) {
  const { transcriptionSegments, utteranceSeq, answerCursorIndex } =
    useTranscriptionData();
  const { autoAnswer, turns } = useCopilotSession();
  const lastSeqRef = useRef<number>(utteranceSeq);
  const onTriggerRef = useRef(onTrigger);
  onTriggerRef.current = onTrigger;

  useEffect(() => {
    if (!enabled) {
      lastSeqRef.current = utteranceSeq;
      return;
    }
    if (utteranceSeq <= lastSeqRef.current) return;
    lastSeqRef.current = utteranceSeq;

    if (!autoAnswer || isBusy) return;
    const question = extractAutoAnswerQuestion(
      transcriptionSegments,
      answerCursorIndex,
    );
    if (!question) return;
    let lastQaTurn = null;
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].kind !== "summarizer") {
        lastQaTurn = turns[i];
        break;
      }
    }
    if (
      lastQaTurn &&
      Date.now() - lastQaTurn.createdAt < 15_000 &&
      isSameInterviewQuestion(lastQaTurn.question, question)
    ) {
      return;
    }
    onTriggerRef.current(question);
  }, [
    answerCursorIndex,
    autoAnswer,
    enabled,
    isBusy,
    transcriptionSegments,
    turns,
    utteranceSeq,
  ]);
}
