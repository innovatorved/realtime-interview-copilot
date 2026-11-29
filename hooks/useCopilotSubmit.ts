"use client";

/** Owns the single-shot Copilot/Summarizer completion flow for the
 *  full Copilot surface using direct BYOK streaming + 3-tier rolling memory. */

import { trackAnalyticsEvent, trackAnalyticsException } from "@/lib/analytics";
import { useCallback, useEffect, useRef, useState } from "react";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import { useTranscription } from "@/components/TranscriptionContext";
import {
  classifyErrorCode,
  humanizeError,
  humanizeHttpStatus,
  scrubSecrets,
} from "@/lib/api-errors";
import { getByok } from "@/lib/byok-local";
import {
  buildSmartCopilotMessages,
  COMPACT_CONTEXT_TOKENS,
  countFinalizedPrefix,
  extractFocusQuestion,
  isContextLengthError,
} from "@/lib/interview-memory";
import { streamChatCompletion } from "@/lib/openai-stream";
import { COPILOT_SYSTEM_PROMPT_KEY, readPrompt } from "@/lib/prompt-storage";
import { reportUsageTelemetry } from "@/lib/session-tracking";
import { createStreamFlusher } from "@/lib/stream-flush";
import { FLAGS } from "@/lib/types";

interface UseCopilotSubmitArgs {
  flag: FLAGS;
  bg: string;
  /** Read-at-submit transcript accessor — keeps `submit` referentially
   *  stable across interim transcription updates. */
  getTranscribedText: () => string;
}

export interface CopilotSubmitHandle {
  completion: string;
  setCompletion: React.Dispatch<React.SetStateAction<string>>;
  isLoading: boolean;
  error: Error | null;
  setError: (err: Error | null) => void;
  submit: (e: React.FormEvent<HTMLFormElement>) => Promise<void>;
  submitQuestion: (questionText: string) => Promise<void>;
  stop: (e?: React.MouseEvent<HTMLButtonElement>) => void;
  regenerate: () => Promise<void>;
  canRegenerate: boolean;
}

function safeHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host.toLowerCase();
  } catch {
    return "";
  }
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
}: UseCopilotSubmitArgs): CopilotSubmitHandle {
  const {
    completion,
    setCompletion,
    turns,
    autoAnswer,
    setAutoAnswerStatus,
    setFocusedQuestion,
    pushCompletedTurn,
  } = useCopilotSession();
  const { transcriptionSegments, answerCursorIndex, markAnsweredUpTo } =
    useTranscription();

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);
  const [canRegenerate, setCanRegenerate] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const lastFailedRef = useRef<{
    flag: FLAGS;
    bg: string;
    prompt: string;
    explicitQuestion?: string;
  } | null>(null);

  const segmentsRef = useRef(transcriptionSegments);
  segmentsRef.current = transcriptionSegments;
  const cursorRef = useRef(answerCursorIndex);
  cursorRef.current = answerCursorIndex;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const autoAnswerRef = useRef(autoAnswer);
  autoAnswerRef.current = autoAnswer;

  const stop = useCallback((e?: React.MouseEvent<HTMLButtonElement>) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
    }
    if (controller.current) {
      controller.current.abort();
      controller.current = null;
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (controller.current) {
        controller.current.abort();
        controller.current = null;
      }
    };
  }, []);

  const runCompletion = useCallback(
    async (
      runFlag: FLAGS,
      runBg: string,
      fallbackPrompt: string,
      explicitQuestion?: string,
    ) => {
      if (isLoading || controller.current) return;

      const segmentsSnapshot = segmentsRef.current;
      const cursorSnapshot = cursorRef.current;
      const isSummarizer = runFlag === FLAGS.SUMMARIZER;
      const hasTranscriptSegments = segmentsSnapshot.some((s) =>
        s.text?.trim(),
      );
      const focusQuestion = isSummarizer
        ? ""
        : extractFocusQuestion(
            segmentsSnapshot,
            cursorSnapshot,
            explicitQuestion,
          ) || fallbackPrompt.trim();

      if (isSummarizer) {
        if (!hasTranscriptSegments && !fallbackPrompt.trim()) {
          setError(new Error(humanizeHttpStatus(0, { kind: "no-input" })));
          return;
        }
      } else if (!focusQuestion.trim()) {
        setError(new Error(humanizeHttpStatus(0, { kind: "no-input" })));
        return;
      }

      setError(null);
      setCompletion("");
      setFocusedQuestion(isSummarizer ? "" : focusQuestion);
      setIsLoading(true);
      if (autoAnswerRef.current && !isSummarizer) {
        setAutoAnswerStatus("thinking");
      }
      controller.current = new AbortController();

      const t0 = performance.now();
      const telemetryFlag = isSummarizer ? "SUMMARIZER" : "COPILOT";
      const promptChars = isSummarizer
        ? fallbackPrompt.trim().length
        : focusQuestion.length;

      trackAnalyticsEvent("completion_generated", {
        mode: isSummarizer ? "summarizer" : "copilot",
        has_context: runBg.length > 0,
        transcription_length: promptChars,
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

        const custom = readPrompt(COPILOT_SYSTEM_PROMPT_KEY) || undefined;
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
          });

        const flusher = createStreamFlusher(() => setCompletion(acc));
        const runStream = (messages: ReturnType<typeof buildMessages>) =>
          streamChatCompletion({
            baseUrl: o.baseUrl,
            apiKey: o.token,
            model: o.modelName,
            messages,
            signal: controller.current?.signal,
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
          flusher.flush();
        } finally {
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
            const latestFocus = extractFocusQuestion(
              segmentsSnapshot,
              cursorSnapshot,
            );
            if (!explicitQuestion || focusQuestion === latestFocus) {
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
          promptChars: focusQuestion.length,
          responseChars: acc.length,
          durationMs: Math.round(performance.now() - t0),
          status: "ok",
          errorCode: null,
          hasImage: false,
          imageCount: 0,
          surface: "full",
        });

        lastFailedRef.current = null;
        setCanRegenerate(false);
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        const message = scrubSecrets(humanizeError(err));
        console.error(
          "Stream error:",
          scrubSecrets(err instanceof Error ? err.message : String(err)),
        );
        setError(new Error(message));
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
            promptChars: focusQuestion.length,
            responseChars: acc.length,
            durationMs: Math.round(performance.now() - t0),
            status: code === "rate_limited" ? "rate_limited" : "error",
            errorCode: code,
            hasImage: false,
            imageCount: 0,
            surface: "full",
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
        setIsLoading(false);
        controller.current = null;
        setAutoAnswerStatus(autoAnswerRef.current ? "listening" : "off");
      }
    },
    [
      isLoading,
      markAnsweredUpTo,
      pushCompletedTurn,
      setAutoAnswerStatus,
      setCompletion,
      setFocusedQuestion,
    ],
  );

  const submit = useCallback(
    async (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      e.stopPropagation();
      await runCompletion(flag, bg, getTranscribedText());
    },
    [bg, flag, runCompletion, getTranscribedText],
  );

  const submitQuestion = useCallback(
    async (questionText: string) => {
      const trimmed = questionText.trim();
      if (!trimmed) return;
      await runCompletion(flag, bg, trimmed, trimmed);
    },
    [bg, flag, runCompletion],
  );

  const regenerate = useCallback(async () => {
    const last = lastFailedRef.current;
    if (!last) return;
    await runCompletion(last.flag, last.bg, last.prompt, last.explicitQuestion);
  }, [runCompletion]);

  return {
    completion,
    setCompletion,
    isLoading,
    error,
    setError,
    submit,
    submitQuestion,
    stop,
    regenerate,
    canRegenerate,
  };
}
