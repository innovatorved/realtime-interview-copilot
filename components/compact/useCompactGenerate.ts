"use client";

/** Owns the single-shot Copilot/Summarizer completion flow for the
 *  compact surface using direct BYOK streaming + 3-tier rolling memory. */

import { trackAnalyticsEvent, trackAnalyticsException } from "@/lib/analytics";
import { useCallback, useRef } from "react";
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
import type { CompactOutputMode } from "./OutputPanel";

interface UseCompactGenerateArgs {
  bg: string;
  transcribedText: string;
  isLoading: boolean;
  setError: (msg: string | null) => void;
  setCompletion: React.Dispatch<React.SetStateAction<string>>;
  setIsLoading: (v: boolean) => void;
  setActiveFlag: (f: FLAGS | null) => void;
  setOutputCollapsed: (v: boolean) => void;
  setOutputMode: (m: CompactOutputMode) => void;
}

export interface CompactGenerateHandle {
  generate: (flag: FLAGS, explicitQuestion?: string) => Promise<void>;
  submitQuestion: (questionText: string, flag?: FLAGS) => Promise<void>;
  abort: () => void;
  controllerRef: React.MutableRefObject<AbortController | null>;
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

export function useCompactGenerate({
  bg,
  transcribedText,
  isLoading,
  setError,
  setCompletion,
  setIsLoading,
  setActiveFlag,
  setOutputCollapsed,
  setOutputMode,
}: UseCompactGenerateArgs): CompactGenerateHandle {
  const controllerRef = useRef<AbortController | null>(null);
  const {
    turns,
    autoAnswer,
    setAutoAnswerStatus,
    setFocusedQuestion,
    pushCompletedTurn,
  } = useCopilotSession();
  const { transcriptionSegments, answerCursorIndex, markAnsweredUpTo } =
    useTranscription();

  const segmentsRef = useRef(transcriptionSegments);
  segmentsRef.current = transcriptionSegments;
  const cursorRef = useRef(answerCursorIndex);
  cursorRef.current = answerCursorIndex;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const autoAnswerRef = useRef(autoAnswer);
  autoAnswerRef.current = autoAnswer;

  const abort = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
      setIsLoading(false);
      setActiveFlag(null);
    }
  }, [setActiveFlag, setIsLoading]);

  const generate = useCallback(
    async (flag: FLAGS, explicitQuestion?: string) => {
      if (isLoading || controllerRef.current) return;

      const segmentsSnapshot = segmentsRef.current;
      const cursorSnapshot = cursorRef.current;
      const isSummarizer = flag === FLAGS.SUMMARIZER;
      const hasTranscriptSegments = segmentsSnapshot.some((s) =>
        s.text?.trim(),
      );
      const focusQuestion = isSummarizer
        ? ""
        : extractFocusQuestion(
            segmentsSnapshot,
            cursorSnapshot,
            explicitQuestion,
          ) || transcribedText.trim();

      if (isSummarizer) {
        if (!hasTranscriptSegments && !transcribedText.trim()) {
          setError(humanizeHttpStatus(0, { kind: "no-input" }));
          return;
        }
      } else if (!focusQuestion) {
        setError(humanizeHttpStatus(0, { kind: "no-input" }));
        return;
      }

      setError(null);
      setCompletion("");
      setFocusedQuestion(isSummarizer ? "" : focusQuestion);
      setIsLoading(true);
      setActiveFlag(flag);
      setOutputCollapsed(false);
      setOutputMode("transcript");
      if (autoAnswerRef.current && !isSummarizer) {
        setAutoAnswerStatus("thinking");
      }
      controllerRef.current = new AbortController();

      const t0 = performance.now();
      const telemetryFlag = isSummarizer ? "SUMMARIZER" : "COPILOT";
      const promptChars = isSummarizer
        ? transcribedText.trim().length
        : focusQuestion.length;

      trackAnalyticsEvent("completion_generated", {
        mode: isSummarizer ? "summarizer" : "copilot",
        has_context: bg.length > 0,
        prompt_length: promptChars,
        has_image: false,
        image_count: 0,
        source: "transcription",
        surface: "compact",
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
            personaPrompt: bg,
            segments: segmentsSnapshot,
            turns: turnsRef.current,
            answerCursorIndex: cursorSnapshot,
            explicitQuestion: isSummarizer
              ? hasTranscriptSegments
                ? undefined
                : transcribedText.trim()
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
            signal: controllerRef.current?.signal,
            maxTokens: o.maxTokens,
            reasoningEffort: o.reasoningEffort,
            onDelta: (text) => {
              acc += text;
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
          surface: "compact",
        });
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        const message = scrubSecrets(humanizeError(err));
        console.error(
          "Stream error:",
          scrubSecrets(err instanceof Error ? err.message : String(err)),
        );
        setError(message);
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
            surface: "compact",
          });
        }
      } finally {
        setIsLoading(false);
        setActiveFlag(null);
        controllerRef.current = null;
        setAutoAnswerStatus(autoAnswerRef.current ? "listening" : "off");
      }
    },
    [
      bg,
      isLoading,
      markAnsweredUpTo,
      pushCompletedTurn,
      setActiveFlag,
      setAutoAnswerStatus,
      setCompletion,
      setError,
      setFocusedQuestion,
      setIsLoading,
      setOutputCollapsed,
      setOutputMode,
      transcribedText,
    ],
  );

  const submitQuestion = useCallback(
    async (questionText: string, flag: FLAGS = FLAGS.COPILOT) => {
      const trimmed = questionText.trim();
      if (!trimmed) return;
      await generate(flag, trimmed);
    },
    [generate],
  );

  return { generate, submitQuestion, abort, controllerRef };
}
