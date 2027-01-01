"use client";

/** Owns the single-shot Copilot/Summarizer completion flow and hands-free
 *  auto-answer VAD trigger for both full and compact Copilot surfaces,
 *  using direct BYOK streaming + 3-tier rolling memory. */

import { createAiObservabilityId } from "@/lib/ai-observability";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useCopilotReadAloud,
  useCopilotSession,
} from "@/components/CopilotSessionProvider";
import {
  useHasTranscript,
  useTranscriptionActions,
  useTranscriptionSession,
  useTranscriptionUtteranceSeq,
} from "@/components/TranscriptionContext";
import {
  humanizeError,
  humanizeHttpStatus,
  scrubSecrets,
} from "@/lib/api-errors";
import { runByokCompletion } from "@/lib/byok-completion";
import {
  buildSmartCopilotMessages,
  COMPACT_CONTEXT_TOKENS,
  countFinalizedPrefix,
  extractAutoAnswerQuestion,
  extractFocusQuestion,
  isSameInterviewQuestion,
} from "@/lib/interview-memory";
import {
  COPILOT_SYSTEM_PROMPT_KEY,
  readPrompt,
  readResponsePreferences,
  SUMMARIZER_SYSTEM_PROMPT_KEY,
} from "@/lib/prompt-storage";
import {
  buildCopilotRefinementPrompt,
  formatRefinementDisplayQuestion,
  type RefinementPreset,
} from "@/lib/refinement-presets";
import { FLAGS } from "@/lib/types";

interface UseCopilotSubmitArgs {
  flag: FLAGS;
  bg?: string;
  /** Read-at-submit interview context accessor — keeps Copilot surfaces from
   *  re-rendering on every interview-context keystroke. */
  getBg?: () => string;
  /** Read-at-submit transcript accessor — keeps `submit` referentially
   *  stable across interim transcription updates. */
  getTranscribedText: () => string;
  surface?: "full" | "compact";
  /** Fired right as a completion begins (after input validation). */
  onStart?: (runFlag: FLAGS) => void;
}

type CopilotErrorKind = "no-input" | "generic" | null;

export interface CopilotSubmitHandle {
  setCompletion: React.Dispatch<React.SetStateAction<string>>;
  isLoading: boolean;
  /** True while retrying a failed completion before the first replacement token arrives. */
  isRegenerating: boolean;
  activeFlag: FLAGS | null;
  error: Error | null;
  errorKind: CopilotErrorKind;
  setError: (err: Error | null, kind?: CopilotErrorKind) => void;
  generate: (runFlag: FLAGS, explicitQuestion?: string) => Promise<void>;
  submit: (e: React.SubmitEvent<HTMLFormElement>) => Promise<void>;
  submitQuestion: (questionText: string, runFlag?: FLAGS) => Promise<void>;
  refine: (preset: RefinementPreset) => Promise<void>;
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
  bg = "",
  getBg,
  getTranscribedText,
  surface = "full",
  onStart,
}: UseCopilotSubmitArgs): CopilotSubmitHandle {
  const { stop: stopReadAloud } = useCopilotReadAloud();
  const {
    getCompletion,
    hasCompletion,
    setCompletion,
    aiSessionId,
    turns,
    activeTurnIndex,
    autoAnswer,
    setAutoAnswerStatus,
    focusedQuestion,
    setFocusedQuestion,
    pushCompletedTurn,
  } = useCopilotSession();
  const { sessionState, errorMessage: transcriptionError } =
    useTranscriptionSession();
  const hasTranscript = useHasTranscript();
  const { markAnsweredUpTo, getTranscriptionSegments, getAnswerCursorIndex } =
    useTranscriptionActions();

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isRegenerating, setIsRegenerating] = useState<boolean>(false);
  const [activeFlag, setActiveFlag] = useState<FLAGS | null>(null);
  const [error, setErrorState] = useState<Error | null>(null);
  const [errorKind, setErrorKind] = useState<CopilotErrorKind>(null);
  const [canRegenerate, setCanRegenerate] = useState(false);

  const setError = useCallback((err: Error | null, kind?: CopilotErrorKind) => {
    setErrorState(err);
    setErrorKind(err ? (kind ?? "generic") : null);
  }, []);

  const controller = useRef<AbortController | null>(null);
  const lastRequestRef = useRef<{
    flag: FLAGS;
    bg: string;
    prompt: string;
    explicitQuestion?: string;
    displayQuestion?: string;
  } | null>(null);

  const sessionStateRef = useRef(sessionState);
  sessionStateRef.current = sessionState;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const activeTurnIndexRef = useRef(activeTurnIndex);
  activeTurnIndexRef.current = activeTurnIndex;
  const focusedQuestionRef = useRef(focusedQuestion);
  focusedQuestionRef.current = focusedQuestion;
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
        setIsRegenerating(false);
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
    if (hasTranscript) {
      setError(null);
    }
  }, [errorKind, hasTranscript, setError]);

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

  useEffect(() => {
    if (turns.length === 0 && !hasCompletion && !error && !isLoading) {
      lastRequestRef.current = null;
      setCanRegenerate(false);
    }
  }, [error, hasCompletion, isLoading, turns.length]);

  const runCompletion = useCallback(
    async (
      runFlag: FLAGS,
      runBg: string,
      fallbackPrompt: string,
      explicitQuestion?: string,
      options?: {
        preserveExistingUntilFirstToken?: boolean;
        displayQuestionOverride?: string;
      },
    ) => {
      if (controller.current) return;

      const segmentsSnapshot = getTranscriptionSegments();
      const cursorSnapshot = getAnswerCursorIndex();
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
      const displayFocus = isSummarizer
        ? ""
        : options?.displayQuestionOverride?.trim() || focusQuestion;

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

      const deferClear = Boolean(
        options?.preserveExistingUntilFirstToken &&
          getCompletion().trim().length > 0,
      );

      stopReadAloud();
      setError(null);
      if (deferClear) {
        setIsRegenerating(true);
      } else {
        setIsRegenerating(false);
        setCompletion("");
      }
      setFocusedQuestion(displayFocus);
      setIsLoading(true);
      setActiveFlag(runFlag);
      onStartRef.current?.(runFlag);
      if (autoAnswerRef.current && !isSummarizer) {
        setAutoAnswerStatus("thinking");
      }
      const reqController = new AbortController();
      controller.current = reqController;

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

      let partialAcc = "";
      let receivedFirstToken = false;

      try {
        const custom = isSummarizer
          ? readPrompt(SUMMARIZER_SYSTEM_PROMPT_KEY) || undefined
          : readPrompt(COPILOT_SYSTEM_PROMPT_KEY) || undefined;
        const responsePreferences = readResponsePreferences();

        const acc = await runByokCompletion({
          buildMessages: (compact) =>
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
              maxContextTokens: compact ? COMPACT_CONTEXT_TOKENS : undefined,
              flag: isSummarizer ? "summarizer" : "copilot",
              responsePreferences,
            }),
          onUpdate: (full) => {
            partialAcc = full;
            if (deferClear && !receivedFirstToken) {
              if (!full.trim()) return;
              receivedFirstToken = true;
              setIsRegenerating(false);
            }
            setCompletion(full);
          },
          aiSessionId,
          aiTraceId: createAiObservabilityId("copilot-trace"),
          aiSpanName: isSummarizer
            ? "interview_summary_completion"
            : "copilot_completion",
          signal: reqController.signal,
          flag: telemetryFlag,
          promptChars,
          hasImage: false,
          imageCount: 0,
          surface,
        });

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
              question: displayFocus,
              answer: acc,
              createdAt: Date.now(),
              kind: "copilot",
            });
          }
        }

        lastRequestRef.current = {
          flag: runFlag,
          bg: runBg,
          prompt: fallbackPrompt,
          explicitQuestion: isSummarizer ? undefined : focusQuestion,
          displayQuestion: isSummarizer ? undefined : displayFocus,
        };
        setCanRegenerate(true);
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        if (partialAcc.trim()) {
          pushCompletedTurn({
            id: makeTurnId(),
            question: isSummarizer ? "Discussion Summary" : focusQuestion,
            answer: partialAcc,
            createdAt: Date.now(),
            kind: isSummarizer ? "summarizer" : "copilot",
            incomplete: true,
          });
        }
        const message = scrubSecrets(humanizeError(err, { scope: "byok" }));
        console.error(
          "Stream error:",
          scrubSecrets(err instanceof Error ? err.message : String(err)),
        );
        setError(new Error(message), "generic");

        lastRequestRef.current = {
          flag: runFlag,
          bg: runBg,
          prompt: fallbackPrompt,
          explicitQuestion: isSummarizer ? undefined : focusQuestion,
          displayQuestion: isSummarizer ? undefined : displayFocus,
        };
        setCanRegenerate(true);
      } finally {
        if (controller.current === reqController) {
          setIsLoading(false);
          setIsRegenerating(false);
          setActiveFlag(null);
          controller.current = null;
          setAutoAnswerStatus(autoAnswerRef.current ? "listening" : "off");
        }
      }
    },
    [
      getAnswerCursorIndex,
      getCompletion,
      getTranscriptionSegments,
      markAnsweredUpTo,
      pushCompletedTurn,
      setAutoAnswerStatus,
      setCompletion,
      setError,
      setFocusedQuestion,
      stopReadAloud,
      surface,
      aiSessionId,
    ],
  );

  const resolveBg = useCallback(() => (getBg ? getBg() : bg), [bg, getBg]);

  const generate = useCallback(
    async (runFlag: FLAGS, explicitQuestion?: string) => {
      await runCompletion(
        runFlag,
        resolveBg(),
        getTranscribedText(),
        explicitQuestion,
      );
    },
    [getTranscribedText, resolveBg, runCompletion],
  );

  const submit = useCallback(
    async (e: React.SubmitEvent<HTMLFormElement>) => {
      e.preventDefault();
      e.stopPropagation();
      await runCompletion(flag, resolveBg(), getTranscribedText());
    },
    [flag, getTranscribedText, resolveBg, runCompletion],
  );

  const submitQuestion = useCallback(
    async (questionText: string, runFlag: FLAGS = FLAGS.COPILOT) => {
      const trimmed = questionText.trim();
      if (!trimmed) return;
      await runCompletion(runFlag, resolveBg(), trimmed, trimmed);
    },
    [resolveBg, runCompletion],
  );

  const refine = useCallback(
    async (preset: RefinementPreset) => {
      if (controller.current) return;
      const list = turnsRef.current;
      const idx = activeTurnIndexRef.current;
      const activeTurn =
        idx >= 0 && idx < list.length ? list[idx] : list[list.length - 1];
      if (activeTurn?.kind === "summarizer") return;
      const baseQuestion =
        activeTurn?.question?.trim() ||
        focusedQuestionRef.current.trim() ||
        lastRequestRef.current?.displayQuestion?.trim() ||
        lastRequestRef.current?.explicitQuestion?.trim() ||
        "";
      const promptQuestion = buildCopilotRefinementPrompt(preset, baseQuestion);
      const displayQuestion = formatRefinementDisplayQuestion(
        preset,
        baseQuestion,
      );
      await runCompletion(
        FLAGS.COPILOT,
        resolveBg(),
        promptQuestion,
        promptQuestion,
        {
          displayQuestionOverride: displayQuestion,
        },
      );
    },
    [resolveBg, runCompletion],
  );

  const regenerate = useCallback(async () => {
    const last = lastRequestRef.current;
    if (last) {
      await runCompletion(
        last.flag,
        last.bg,
        last.prompt,
        last.explicitQuestion,
        {
          preserveExistingUntilFirstToken: true,
          displayQuestionOverride: last.displayQuestion,
        },
      );
      return;
    }
    const list = turnsRef.current;
    const idx = activeTurnIndexRef.current;
    const fallbackTurn =
      idx >= 0 && idx < list.length ? list[idx] : list[list.length - 1];
    if (!fallbackTurn) return;
    if (fallbackTurn.kind === "summarizer") {
      await runCompletion(
        FLAGS.SUMMARIZER,
        resolveBg(),
        getTranscribedText(),
        undefined,
        {
          preserveExistingUntilFirstToken: true,
        },
      );
    } else {
      await runCompletion(
        FLAGS.COPILOT,
        resolveBg(),
        fallbackTurn.question,
        fallbackTurn.question,
        { preserveExistingUntilFirstToken: true },
      );
    }
  }, [getTranscribedText, resolveBg, runCompletion]);

  const activeTurn =
    activeTurnIndex >= 0 ? turns[activeTurnIndex] : turns[turns.length - 1];
  const effectiveCanRegenerate =
    canRegenerate ||
    (!isLoading &&
      !error &&
      Boolean(activeTurn && activeTurn.kind !== "summarizer"));

  return useMemo(
    () => ({
      setCompletion,
      isLoading,
      isRegenerating,
      activeFlag,
      error,
      errorKind,
      setError,
      generate,
      submit,
      submitQuestion,
      refine,
      stop,
      regenerate,
      canRegenerate: effectiveCanRegenerate,
    }),
    [
      setCompletion,
      isLoading,
      isRegenerating,
      activeFlag,
      error,
      errorKind,
      setError,
      generate,
      submit,
      submitQuestion,
      refine,
      stop,
      regenerate,
      effectiveCanRegenerate,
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
  const utteranceSeq = useTranscriptionUtteranceSeq();
  const { getTranscriptionSegments, getAnswerCursorIndex } =
    useTranscriptionActions();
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
      getTranscriptionSegments(),
      getAnswerCursorIndex(),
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
    autoAnswer,
    enabled,
    getAnswerCursorIndex,
    getTranscriptionSegments,
    isBusy,
    turns,
    utteranceSeq,
  ]);
}
