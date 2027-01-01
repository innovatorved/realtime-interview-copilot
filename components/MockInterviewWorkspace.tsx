"use client";

import {
  ArrowRight,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  Keyboard,
  Loader2,
  Mic,
  MicOff,
  Play,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
  Square,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCopilotSession } from "@/components/CopilotSessionProvider";
import { useInterviewContext } from "@/components/InterviewContextProvider";
import SafeMarkdown from "@/components/SafeMarkdown";
import { AlertBanner } from "@/components/shell/AlertBanner";
import { PageHeading } from "@/components/shell/PageHeading";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/Kbd";
import { useAskMic } from "@/hooks/useAskMic";
import { createAiObservabilityId } from "@/lib/ai-observability";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { humanizeError, scrubSecrets } from "@/lib/api-errors";
import {
  MISSING_BYOK_CONFIG_ERROR,
  runByokCompletion,
} from "@/lib/byok-completion";
import {
  buildDebriefPromptMessages,
  COMPACT_CONTEXT_TOKENS,
  parseDebriefMarkdown,
  type SessionDebrief,
} from "@/lib/interview-memory";
import {
  buildMockFollowUpMessages,
  buildMockHintPreviewMessages,
  buildMockInterviewerQuestionMessages,
  buildMockSessionTranscriptSegments,
  buildMockSessionTurns,
  clampMockQuestionCount,
  createMockArchiveSnapshot,
  DEFAULT_MOCK_QUESTIONS,
  deriveMockTopicLabel,
  extractMockTopicTags,
  formatMockElapsed,
  MOCK_QUESTION_COUNT_OPTIONS,
  type MockInputMode,
  type MockRoundType,
  type MockSessionStatus,
  type MockTurn,
  resolveDefaultRoundType,
} from "@/lib/mock-interview";
import { buildContextBlock } from "@/lib/prompt-context";
import {
  COPILOT_SYSTEM_PROMPT_KEY,
  readPrompt,
  readResponsePreferences,
} from "@/lib/prompt-storage";
import { type HistoryData, INTERVIEW_STAGE_OPTIONS } from "@/lib/types";
import { cn } from "@/lib/utils";

interface MockInterviewWorkspaceProps {
  addInSavedData: (data: HistoryData) => Promise<boolean> | boolean | void;
  isActive?: boolean;
  onOpenNotes?: () => void;
  onOpenSettings?: () => void;
}

function makeMockTurnId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `mock-turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function MockInterviewWorkspace({
  addInSavedData,
  isActive = false,
  onOpenNotes,
  onOpenSettings,
}: MockInterviewWorkspaceProps) {
  const {
    profileName,
    company,
    stage,
    interviewNotes,
    resumeText,
    resumeFileName,
    jobDescription,
  } = useInterviewContext();
  const { savePracticeSessionArchive } = useCopilotSession();

  const [roundType, setRoundType] = useState<MockRoundType>(() =>
    resolveDefaultRoundType(stage),
  );
  const [questionCount, setQuestionCount] = useState<number>(
    DEFAULT_MOCK_QUESTIONS,
  );
  const [inputMode, setInputMode] = useState<MockInputMode>("text");
  const [hintsEnabled, setHintsEnabled] = useState<boolean>(true);
  const [status, setStatus] = useState<MockSessionStatus>("idle");
  const [turns, setTurns] = useState<MockTurn[]>([]);
  const [answerDraft, setAnswerDraft] = useState<string>("");
  const [elapsedMs, setElapsedMs] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [isMissingByok, setIsMissingByok] = useState<boolean>(false);

  // Copilot Grounding Preview state (isolated from live CopilotSessionProvider)
  const [hintContent, setHintContent] = useState<string>("");
  const [hintLatencyMs, setHintLatencyMs] = useState<number | null>(null);
  const [isHintLoading, setIsHintLoading] = useState<boolean>(false);
  const [hintError, setHintError] = useState<string | null>(null);
  const [hintSaved, setHintSaved] = useState<boolean>(false);
  const [hintPromptKey, setHintPromptKey] = useState<string>("");

  // Post-session debrief state
  const [debriefStreamingText, setDebriefStreamingText] = useState<string>("");
  const [debrief, setDebrief] = useState<SessionDebrief | null>(null);
  const [archivedSessionId, setArchivedSessionId] = useState<string | null>(
    null,
  );

  const mockAiSessionIdRef = useRef<string>(
    createAiObservabilityId("mock-session"),
  );
  const interviewerAbortRef = useRef<AbortController | null>(null);
  const hintAbortRef = useRef<AbortController | null>(null);
  const debriefAbortRef = useRef<AbortController | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const stageSyncedRef = useRef<boolean>(false);
  const micPrefixRef = useRef<string>("");
  const turnsRef = useRef<MockTurn[]>(turns);
  turnsRef.current = turns;

  // Sync default round type once when active profile stage hydrates while idle.
  useEffect(() => {
    if (status === "idle" && stage && !stageSyncedRef.current) {
      stageSyncedRef.current = true;
      setRoundType(resolveDefaultRoundType(stage));
    }
  }, [stage, status]);

  // Isolated microphone dictation for Mock answers (does not touch TranscriptionContext).
  const askMic = useAskMic({
    onTranscript: (liveText) => {
      const prefix = micPrefixRef.current;
      const joined = prefix ? `${prefix.trimEnd()} ${liveText}` : liveText;
      setAnswerDraft(joined);
    },
    onFinal: (finalText) => {
      const prefix = micPrefixRef.current;
      const joined = prefix ? `${prefix.trimEnd()} ${finalText}` : finalText;
      setAnswerDraft(joined);
      micPrefixRef.current = "";
    },
  });

  // Abort in-flight streams and mic on unmount.
  useEffect(() => {
    return () => {
      interviewerAbortRef.current?.abort();
      hintAbortRef.current?.abort();
      debriefAbortRef.current?.abort();
      void askMic.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const personaPrompt = useMemo(
    () =>
      buildContextBlock({
        existingBg: interviewNotes,
        resumeText,
        jobDescription,
      }),
    [interviewNotes, resumeText, jobDescription],
  );

  const responsePreferences = useMemo(() => readResponsePreferences(), []);

  const activeTurn = useMemo(
    () => turns.find((t) => t.stage !== "completed") ?? null,
    [turns],
  );

  const activePromptForHint = useMemo(() => {
    if (!activeTurn) return null;
    if (
      activeTurn.stage === "awaiting-followup" &&
      activeTurn.followUpQuestion?.trim()
    ) {
      return {
        key: `${activeTurn.id}:followup`,
        text: activeTurn.followUpQuestion.trim(),
      };
    }
    if (activeTurn.stage === "awaiting-answer" && activeTurn.question.trim()) {
      return {
        key: `${activeTurn.id}:main`,
        text: activeTurn.question.trim(),
      };
    }
    return null;
  }, [activeTurn]);

  const completedTurnsCount = useMemo(
    () => turns.filter((t) => t.stage === "completed").length,
    [turns],
  );

  const currentQuestionNumber = useMemo(() => {
    if (status === "idle") return 0;
    if (activeTurn) return activeTurn.index;
    return Math.min(questionCount, turns.length);
  }, [activeTurn, questionCount, status, turns.length]);

  const progressPercent = useMemo(() => {
    if (questionCount <= 0) return 0;
    if (status === "completed") return 100;
    return Math.min(
      100,
      Math.round((completedTurnsCount / questionCount) * 100),
    );
  }, [completedTurnsCount, questionCount, status]);

  // Live elapsed timer for the active question card.
  useEffect(() => {
    if (status !== "in-progress" || !activeTurn) {
      setElapsedMs(0);
      return;
    }
    const update = () => {
      setElapsedMs(Math.max(0, Date.now() - activeTurn.startedAt));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [activeTurn, status]);

  // Keep thread scrolled to latest turn.
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [turns, debriefStreamingText, status]);

  const abortAllRequests = useCallback(() => {
    interviewerAbortRef.current?.abort();
    interviewerAbortRef.current = null;
    hintAbortRef.current?.abort();
    hintAbortRef.current = null;
    debriefAbortRef.current?.abort();
    debriefAbortRef.current = null;
  }, []);

  const runHintPreview = useCallback(
    async (promptKey: string, questionText: string) => {
      hintAbortRef.current?.abort();
      const controller = new AbortController();
      hintAbortRef.current = controller;

      setIsHintLoading(true);
      setHintError(null);
      setHintContent("");
      setHintLatencyMs(null);
      setHintSaved(false);
      setHintPromptKey(promptKey);

      const started = performance.now();
      const customCopilotPrompt = readPrompt(COPILOT_SYSTEM_PROMPT_KEY);
      const latestPrefs = readResponsePreferences();
      const completedPrior = turnsRef.current.filter(
        (t) => t.stage === "completed",
      );

      try {
        const result = await runByokCompletion({
          buildMessages: (compact) =>
            buildMockHintPreviewMessages({
              question: questionText,
              personaPrompt,
              previousTurns: completedPrior,
              customCopilotPrompt,
              responsePreferences: latestPrefs,
              compact,
            }),
          onUpdate: (acc) => {
            if (hintAbortRef.current === controller) {
              setHintContent(acc);
            }
          },
          aiSessionId: mockAiSessionIdRef.current,
          aiTraceId: createAiObservabilityId("mock-hint"),
          aiSpanName: "mock_copilot_hint_preview",
          signal: controller.signal,
          flag: "COPILOT",
          promptChars: questionText.length + personaPrompt.length,
          surface: "full",
        });

        if (hintAbortRef.current === controller) {
          setHintContent(result);
          setHintLatencyMs(
            Math.max(1, Math.round(performance.now() - started)),
          );
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        if (hintAbortRef.current === controller) {
          const msg = scrubSecrets(humanizeError(err, { scope: "byok" }));
          setHintError(msg || "Failed to generate Copilot hint preview.");
        }
      } finally {
        if (hintAbortRef.current === controller) {
          hintAbortRef.current = null;
          setIsHintLoading(false);
        }
      }
    },
    [personaPrompt],
  );

  // Automatically trigger Copilot Grounding Preview when hints are enabled and a new question is active.
  useEffect(() => {
    if (!hintsEnabled) {
      hintAbortRef.current?.abort();
      hintAbortRef.current = null;
      setIsHintLoading(false);
      return;
    }
    if (status !== "in-progress" || !activePromptForHint) return;
    if (hintPromptKey === activePromptForHint.key) return;
    void runHintPreview(activePromptForHint.key, activePromptForHint.text);
  }, [
    activePromptForHint,
    hintPromptKey,
    hintsEnabled,
    runHintPreview,
    status,
  ]);

  const streamQuestion = useCallback(
    async (nextIndex: number, priorTurns: MockTurn[]) => {
      interviewerAbortRef.current?.abort();
      const controller = new AbortController();
      interviewerAbortRef.current = controller;

      const turnId = makeMockTurnId();
      const placeholderTurn: MockTurn = {
        id: turnId,
        index: nextIndex,
        question: "",
        topicLabel: `${roundType} Question ${nextIndex}`,
        tags: extractMockTopicTags("", roundType),
        answer: "",
        stage: "streaming-question",
        startedAt: Date.now(),
      };

      setError(null);
      setIsMissingByok(false);
      setTurns([...priorTurns, placeholderTurn]);
      setHintContent("");
      setHintLatencyMs(null);
      setHintError(null);
      setHintPromptKey("");

      try {
        const questionText = await runByokCompletion({
          buildMessages: (compact) =>
            buildMockInterviewerQuestionMessages({
              roundType,
              questionIndex: nextIndex,
              totalQuestions: questionCount,
              personaPrompt,
              company,
              profileName,
              previousTurns: priorTurns,
              compact,
            }),
          onUpdate: (acc) => {
            if (interviewerAbortRef.current !== controller) return;
            setTurns((prev) =>
              prev.map((t) => (t.id === turnId ? { ...t, question: acc } : t)),
            );
          },
          aiSessionId: mockAiSessionIdRef.current,
          aiTraceId: createAiObservabilityId("mock-question"),
          aiSpanName: "mock_interviewer_question",
          signal: controller.signal,
          flag: "COPILOT",
          promptChars: personaPrompt.length + 320,
          surface: "full",
        });

        if (interviewerAbortRef.current !== controller) return;
        const cleaned = questionText.trim();
        setTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  question: cleaned,
                  topicLabel: deriveMockTopicLabel(
                    cleaned,
                    roundType,
                    nextIndex,
                  ),
                  tags: extractMockTopicTags(cleaned, roundType),
                  stage: "awaiting-answer",
                  startedAt: Date.now(),
                }
              : t,
          ),
        );
        window.setTimeout(() => {
          if (inputMode === "text") {
            textareaRef.current?.focus();
          }
        }, 40);
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        const rawMsg = err instanceof Error ? err.message : "";
        setIsMissingByok(rawMsg === MISSING_BYOK_CONFIG_ERROR);
        const msg = scrubSecrets(humanizeError(err, { scope: "byok" }));
        setError(msg || "Failed to generate mock interview question.");
        setTurns(priorTurns);
        if (priorTurns.length === 0) {
          setStatus("idle");
        }
      } finally {
        if (interviewerAbortRef.current === controller) {
          interviewerAbortRef.current = null;
        }
      }
    },
    [company, inputMode, personaPrompt, profileName, questionCount, roundType],
  );

  const runDebriefAndArchive = useCallback(
    async (finalTurns: MockTurn[]) => {
      abortAllRequests();
      if (askMic.isActive) {
        await askMic.cancel();
      }

      const normalizedTurns: MockTurn[] = finalTurns
        .filter((t) => t.question.trim().length > 0)
        .map((t) => ({
          ...t,
          stage: "completed",
          completedAt: t.completedAt ?? Date.now(),
        }));

      if (normalizedTurns.length === 0) {
        setStatus("idle");
        setTurns([]);
        return;
      }

      setTurns(normalizedTurns);
      setStatus("debriefing");
      setDebrief(null);
      setDebriefStreamingText("");
      setArchivedSessionId(null);
      setError(null);
      setIsMissingByok(false);

      const controller = new AbortController();
      debriefAbortRef.current = controller;

      const segments = buildMockSessionTranscriptSegments(normalizedTurns);
      const copilotTurns = buildMockSessionTurns(normalizedTurns);

      let debriefMarkdown = "";
      let parsedDebrief: SessionDebrief | null = null;

      try {
        debriefMarkdown = await runByokCompletion({
          buildMessages: (compact) =>
            buildDebriefPromptMessages({
              personaPrompt,
              segments,
              turns: copilotTurns,
              askMessages: [],
              completion: "",
              maxContextTokens: compact ? COMPACT_CONTEXT_TOKENS : undefined,
            }),
          onUpdate: (acc) => {
            if (debriefAbortRef.current === controller) {
              setDebriefStreamingText(acc);
            }
          },
          aiSessionId: mockAiSessionIdRef.current,
          aiTraceId: createAiObservabilityId("mock-debrief"),
          aiSpanName: "mock_session_debrief",
          signal: controller.signal,
          flag: "SUMMARIZER",
          promptChars:
            personaPrompt.length +
            segments.reduce((acc, s) => acc + s.text.length, 0),
          surface: "full",
        });

        if (debriefAbortRef.current !== controller) return;
        if (debriefMarkdown.trim()) {
          parsedDebrief = parseDebriefMarkdown(debriefMarkdown);
          setDebrief(parsedDebrief);
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        const rawMsg = err instanceof Error ? err.message : "";
        setIsMissingByok(rawMsg === MISSING_BYOK_CONFIG_ERROR);
        const msg = scrubSecrets(humanizeError(err, { scope: "byok" }));
        setError(
          msg ||
            "Session archived, but debrief generation failed. You can regenerate it in Notes.",
        );
      } finally {
        if (debriefAbortRef.current === controller) {
          debriefAbortRef.current = null;
        }
      }

      const snapshot = createMockArchiveSnapshot({
        roundType,
        questionCount,
        company,
        profileName,
        turns: normalizedTurns,
        debrief: parsedDebrief,
        debriefMarkdown,
      });

      if (snapshot) {
        await savePracticeSessionArchive(snapshot);
        setArchivedSessionId(snapshot.id);
      }

      trackAnalyticsEvent("mock_interview_completed", {
        round_type: roundType,
        question_count: questionCount,
        completed_questions: normalizedTurns.length,
        has_debrief: Boolean(parsedDebrief),
      });

      setStatus("completed");
    },
    [
      abortAllRequests,
      askMic,
      company,
      personaPrompt,
      profileName,
      questionCount,
      roundType,
      savePracticeSessionArchive,
    ],
  );

  const handleStartMock = useCallback(() => {
    abortAllRequests();
    mockAiSessionIdRef.current = createAiObservabilityId("mock-session");
    setStatus("in-progress");
    setTurns([]);
    setAnswerDraft("");
    setDebrief(null);
    setDebriefStreamingText("");
    setArchivedSessionId(null);
    setError(null);
    setIsMissingByok(false);
    trackAnalyticsEvent("mock_interview_started", {
      round_type: roundType,
      question_count: questionCount,
      input_mode: inputMode,
    });
    void streamQuestion(1, []);
  }, [abortAllRequests, inputMode, questionCount, roundType, streamQuestion]);

  const handleResetMock = useCallback(() => {
    abortAllRequests();
    if (askMic.isActive) {
      void askMic.cancel();
    }
    setStatus("idle");
    setTurns([]);
    setAnswerDraft("");
    setDebrief(null);
    setDebriefStreamingText("");
    setArchivedSessionId(null);
    setHintContent("");
    setHintLatencyMs(null);
    setHintError(null);
    setHintPromptKey("");
    setError(null);
    setIsMissingByok(false);
  }, [abortAllRequests, askMic]);

  const advanceToNextQuestion = useCallback(
    async (updatedTurns: MockTurn[]) => {
      const nextIndex = updatedTurns.length + 1;
      if (nextIndex > questionCount) {
        await runDebriefAndArchive(updatedTurns);
      } else {
        await streamQuestion(nextIndex, updatedTurns);
      }
    },
    [questionCount, runDebriefAndArchive, streamQuestion],
  );

  const handleSubmitAnswer = useCallback(async () => {
    if (status !== "in-progress" || !activeTurn) return;
    if (
      activeTurn.stage === "streaming-question" ||
      activeTurn.stage === "streaming-followup"
    ) {
      return;
    }

    let finalAnswer = answerDraft.trim();
    if (askMic.isActive) {
      const stoppedText = await askMic.stop();
      if (stoppedText.trim()) {
        finalAnswer = answerDraft.trim() || stoppedText.trim();
      }
    }

    if (!finalAnswer) return;

    setAnswerDraft("");
    setError(null);

    if (activeTurn.stage === "awaiting-answer") {
      // Record primary answer and stream one adaptive follow-up question.
      const updatedTurn: MockTurn = {
        ...activeTurn,
        answer: finalAnswer,
        followUpQuestion: "",
        stage: "streaming-followup",
      };
      const nextTurns = turnsRef.current.map((t) =>
        t.id === activeTurn.id ? updatedTurn : t,
      );
      setTurns(nextTurns);

      interviewerAbortRef.current?.abort();
      const controller = new AbortController();
      interviewerAbortRef.current = controller;

      try {
        const followUpText = await runByokCompletion({
          buildMessages: (compact) =>
            buildMockFollowUpMessages({
              roundType,
              personaPrompt,
              company,
              question: activeTurn.question,
              candidateAnswer: finalAnswer,
              compact,
            }),
          onUpdate: (acc) => {
            if (interviewerAbortRef.current !== controller) return;
            setTurns((prev) =>
              prev.map((t) =>
                t.id === activeTurn.id ? { ...t, followUpQuestion: acc } : t,
              ),
            );
          },
          aiSessionId: mockAiSessionIdRef.current,
          aiTraceId: createAiObservabilityId("mock-followup"),
          aiSpanName: "mock_interviewer_followup",
          signal: controller.signal,
          flag: "COPILOT",
          promptChars:
            activeTurn.question.length +
            finalAnswer.length +
            personaPrompt.length,
          surface: "full",
        });

        if (interviewerAbortRef.current !== controller) return;
        const cleanedFollowUp = followUpText.trim();
        if (cleanedFollowUp) {
          setTurns((prev) =>
            prev.map((t) =>
              t.id === activeTurn.id
                ? {
                    ...t,
                    followUpQuestion: cleanedFollowUp,
                    stage: "awaiting-followup",
                  }
                : t,
            ),
          );
          window.setTimeout(() => {
            if (inputMode === "text") {
              textareaRef.current?.focus();
            }
          }, 40);
        } else {
          const completedTurns = nextTurns.map((t) =>
            t.id === activeTurn.id
              ? { ...t, stage: "completed" as const, completedAt: Date.now() }
              : t,
          );
          await advanceToNextQuestion(completedTurns);
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        const msg = scrubSecrets(humanizeError(err, { scope: "byok" }));
        setError(
          msg || "Could not generate follow-up; advancing to next question.",
        );
        const completedTurns = nextTurns.map((t) =>
          t.id === activeTurn.id
            ? {
                ...t,
                followUpQuestion: undefined,
                stage: "completed" as const,
                completedAt: Date.now(),
              }
            : t,
        );
        await advanceToNextQuestion(completedTurns);
      } finally {
        if (interviewerAbortRef.current === controller) {
          interviewerAbortRef.current = null;
        }
      }
      return;
    }

    if (activeTurn.stage === "awaiting-followup") {
      const completedTurns = turnsRef.current.map((t) =>
        t.id === activeTurn.id
          ? {
              ...t,
              followUpAnswer: finalAnswer,
              stage: "completed" as const,
              completedAt: Date.now(),
            }
          : t,
      );
      setTurns(completedTurns);
      await advanceToNextQuestion(completedTurns);
    }
  }, [
    activeTurn,
    advanceToNextQuestion,
    answerDraft,
    askMic,
    company,
    inputMode,
    personaPrompt,
    roundType,
    status,
  ]);

  const handleSkipOrNextQuestion = useCallback(async () => {
    if (status !== "in-progress" || !activeTurn) return;
    interviewerAbortRef.current?.abort();
    interviewerAbortRef.current = null;
    if (askMic.isActive) {
      await askMic.cancel();
    }
    const draft = answerDraft.trim();
    setAnswerDraft("");

    const completedTurns = turnsRef.current.map((t) => {
      if (t.id !== activeTurn.id) return t;
      if (t.stage === "awaiting-followup") {
        return {
          ...t,
          followUpAnswer: draft || t.followUpAnswer,
          stage: "completed" as const,
          completedAt: Date.now(),
        };
      }
      return {
        ...t,
        answer: draft || t.answer || "(Skipped)",
        stage: "completed" as const,
        completedAt: Date.now(),
      };
    });
    setTurns(completedTurns);
    await advanceToNextQuestion(completedTurns);
  }, [activeTurn, advanceToNextQuestion, answerDraft, askMic, status]);

  const handleToggleMic = useCallback(async () => {
    if (askMic.isActive) {
      await askMic.stop();
      return;
    }
    setInputMode("voice");
    micPrefixRef.current = answerDraft.trim();
    await askMic.start();
  }, [answerDraft, askMic]);

  const handleSaveHintNote = useCallback(async () => {
    if (!hintContent.trim()) return;
    const heading = activePromptForHint?.text
      ? `### Mock Practice Hint — ${roundType}\n**Question:** ${activePromptForHint.text}\n\n`
      : `### Mock Practice Hint — ${roundType}\n\n`;
    const ok = await addInSavedData({
      data: `${heading}${hintContent.trim()}`,
      tag: "Practice",
    });
    if (ok !== false) {
      setHintSaved(true);
      window.setTimeout(() => setHintSaved(false), 1800);
    }
  }, [activePromptForHint, addInSavedData, hintContent, roundType]);

  const handleComposerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void handleSubmitAnswer();
      }
    },
    [handleSubmitAnswer],
  );

  const profileSummary = useMemo(() => {
    const parts = [
      company.trim() || profileName.trim() || "Active Profile",
      roundType,
      resumeFileName?.trim() || "No resume attached",
    ];
    return parts.join(" · ");
  }, [company, profileName, resumeFileName, roundType]);

  const groundingSourceLabel =
    resumeFileName?.trim() || profileName.trim() || "Active Profile";

  const isInterviewerStreaming =
    activeTurn?.stage === "streaming-question" ||
    activeTurn?.stage === "streaming-followup";

  const canSubmitAnswer =
    status === "in-progress" &&
    Boolean(activeTurn) &&
    !isInterviewerStreaming &&
    answerDraft.trim().length > 0;

  const turnDisplayLabel =
    status === "idle"
      ? `TURN 00 / ${String(questionCount).padStart(2, "0")}`
      : `TURN ${String(Math.max(1, currentQuestionNumber)).padStart(2, "0")} / ${String(questionCount).padStart(2, "0")}`;

  const styleSummaryLabel = `${responsePreferences.tone} · ${responsePreferences.answerLength}`;

  return (
    <div
      className="flex min-h-0 w-full flex-1 flex-col gap-3 px-3 py-3 sm:px-4 sm:py-4 md:h-full md:overflow-hidden"
      data-active={isActive ? "true" : "false"}
    >
      <PageHeading srOnly>Mock Interview</PageHeading>

      {error && (
        <AlertBanner
          message={error}
          variant="error"
          onDismiss={() => setError(null)}
          className="w-full shrink-0 rounded-lg"
          action={
            isMissingByok && onOpenSettings ? (
              <button
                type="button"
                onClick={onOpenSettings}
                className="rounded-md border border-destructive/30 bg-destructive/15 px-2.5 py-1 text-xs font-medium text-destructive transition-colors hover:bg-destructive/25 cursor-pointer"
              >
                Open Settings
              </button>
            ) : undefined
          }
        />
      )}

      {/* Compact Full-Width Rounded Session Setup & Progress Toolbar */}
      <section
        aria-label="Mock interview setup and controls"
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border-default bg-surface-raised px-3.5 py-2"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden
              className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                status === "in-progress"
                  ? "animate-recording-pulse bg-accent"
                  : "bg-accent/70",
              )}
            />
            <span
              className="max-w-[260px] truncate text-xs font-medium text-text-primary sm:max-w-[340px]"
              title={profileSummary}
            >
              {profileSummary}
            </span>
          </div>

          <span className="hidden text-border-default sm:inline" aria-hidden>
            |
          </span>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Round selector"
              value={roundType}
              disabled={status === "in-progress" || status === "debriefing"}
              onChange={(e) => setRoundType(e.target.value as MockRoundType)}
              className="h-7 rounded-lg border border-border-default bg-surface-overlay px-2 text-xs text-text-primary focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
            >
              {INTERVIEW_STAGE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>

            <select
              aria-label="Question count"
              value={questionCount}
              disabled={status === "in-progress" || status === "debriefing"}
              onChange={(e) =>
                setQuestionCount(clampMockQuestionCount(Number(e.target.value)))
              }
              className="h-7 rounded-lg border border-border-default bg-surface-overlay px-2 font-mono text-[11px] text-text-primary focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
            >
              {MOCK_QUESTION_COUNT_OPTIONS.map((count) => (
                <option key={count} value={count}>
                  {count} Questions
                </option>
              ))}
            </select>

            <div
              role="group"
              aria-label="Answer input mode"
              className="inline-flex h-7 items-center rounded-lg border border-border-default bg-surface-inset p-0.5"
            >
              <button
                type="button"
                aria-pressed={inputMode === "text"}
                onClick={() => setInputMode("text")}
                className={cn(
                  "inline-flex h-full items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer",
                  inputMode === "text"
                    ? "bg-surface-active text-text-primary"
                    : "text-text-tertiary hover:text-text-secondary",
                )}
              >
                <Keyboard className="h-3 w-3" aria-hidden />
                <span>Text</span>
              </button>
              <button
                type="button"
                aria-pressed={inputMode === "voice"}
                onClick={() => setInputMode("voice")}
                className={cn(
                  "inline-flex h-full items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer",
                  inputMode === "voice"
                    ? "bg-surface-active text-text-primary"
                    : "text-text-tertiary hover:text-text-secondary",
                )}
              >
                <Mic className="h-3 w-3" aria-hidden />
                <span>Voice</span>
              </button>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-inset px-2.5 py-1">
            <span className="font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
              Progress
            </span>
            <span className="font-mono text-[11px] font-medium tabular-nums text-accent-text">
              Question {currentQuestionNumber} of {questionCount}
            </span>
          </div>

          <label className="flex cursor-pointer select-none items-center gap-2">
            <span className="text-xs text-text-secondary">Copilot Hints</span>
            <button
              type="button"
              role="switch"
              aria-checked={hintsEnabled}
              aria-label="Toggle Copilot Hints"
              onClick={() => setHintsEnabled((prev) => !prev)}
              className={cn(
                "relative inline-flex h-5 w-9 items-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
                hintsEnabled ? "bg-accent" : "bg-surface-active",
              )}
            >
              <span
                className={cn(
                  "inline-block h-3.5 w-3.5 transform rounded-full bg-accent-foreground transition-transform duration-150",
                  hintsEnabled ? "translate-x-4" : "translate-x-1",
                )}
              />
            </button>
          </label>

          {status === "idle" ? (
            <Button
              type="button"
              size="sm"
              onClick={handleStartMock}
              className="h-7 gap-1.5 bg-accent px-3 text-xs font-semibold text-accent-foreground hover:bg-accent-hover"
            >
              <Play className="h-3 w-3 fill-current" aria-hidden />
              <span>Start Mock</span>
            </Button>
          ) : status === "in-progress" ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void runDebriefAndArchive(turnsRef.current)}
              className="h-7 px-3 text-xs"
            >
              End &amp; Debrief
            </Button>
          ) : status === "debriefing" ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled
              className="h-7 gap-1.5 px-3 text-xs"
            >
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              <span>Debriefing…</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleResetMock}
              className="h-7 gap-1.5 px-3 text-xs"
            >
              <RotateCcw className="h-3 w-3" aria-hidden />
              <span>New Mock</span>
            </Button>
          )}
        </div>
      </section>

      {/* Two Side-by-Side Rounded Panels */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        {/* Left Panel (55%): MOCK INTERVIEWER */}
        <section
          aria-label="Mock interviewer thread"
          className="flex min-h-[360px] flex-1 flex-col overflow-hidden rounded-xl border border-border-default bg-surface-raised lg:min-h-0 lg:w-[55%] lg:flex-none"
        >
          {/* Panel Header */}
          <div className="flex shrink-0 items-center justify-between border-b border-border-subtle bg-surface-raised px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-text-secondary">
                MOCK INTERVIEWER
              </span>
              <span
                className={cn(
                  "rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase",
                  status === "in-progress"
                    ? "border-accent/35 bg-accent-muted text-accent-text"
                    : status === "completed" || status === "debriefing"
                      ? "border-info/30 bg-info/10 text-info"
                      : "border-border-subtle bg-surface-overlay text-text-tertiary",
                )}
              >
                {status === "in-progress"
                  ? "LIVE"
                  : status === "debriefing"
                    ? "DEBRIEFING"
                    : status === "completed"
                      ? "COMPLETED"
                      : "READY"}
              </span>
            </div>
            <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
              {turnDisplayLabel}
            </span>
          </div>

          {/* Multi-Turn Interview Thread */}
          <div
            ref={threadRef}
            className="custom-scrollbar flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4"
          >
            {status === "idle" && turns.length === 0 ? (
              <div className="my-auto flex flex-col items-start gap-3 rounded-xl border border-border-subtle bg-surface-elevated p-5">
                <div className="inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent-muted px-2.5 py-0.5 font-mono text-[10px] uppercase text-accent-text">
                  <span>Practice Mode</span>
                  <span>·</span>
                  <span>Isolated from Live Copilot</span>
                </div>
                <div className="space-y-1">
                  <h2 className="text-base font-semibold tracking-tight text-text-primary">
                    Rehearse a {roundType} round before going live
                  </h2>
                  <p className="text-xs leading-relaxed text-text-secondary">
                    Answer {questionCount} tailored questions grounded in{" "}
                    <span className="font-medium text-text-primary">
                      {groundingSourceLabel}
                    </span>
                    , get one adaptive follow-up per question, preview Copilot
                    grounding hints, and receive an automatic structured debrief
                    saved under Notes &amp; History.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleStartMock}
                    className="h-8 gap-1.5 bg-accent px-3.5 text-xs font-semibold text-accent-foreground hover:bg-accent-hover"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" aria-hidden />
                    <span>Start {roundType} Mock</span>
                  </Button>
                  <span className="text-[11px] text-text-tertiary">
                    No system audio capture required · Works with text or mic
                    dictation
                  </span>
                </div>
              </div>
            ) : (
              <>
                {turns.map((turn) => {
                  const isCompleted = turn.stage === "completed";
                  if (isCompleted) {
                    return (
                      <article
                        key={turn.id}
                        className="flex flex-col gap-2.5 rounded-xl border border-border-subtle bg-surface-elevated/80 p-3.5 opacity-90"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
                            TURN {turn.index} · AI INTERVIEWER
                          </span>
                          <span className="inline-flex items-center gap-1 rounded border border-border-subtle bg-surface-overlay px-2 py-0.5 font-mono text-[10px] text-accent-text">
                            <CheckCircle2
                              className="h-3 w-3 shrink-0"
                              aria-hidden
                            />
                            <span>COMPLETED</span>
                          </span>
                        </div>
                        <p className="text-[13px] leading-relaxed text-text-primary">
                          {turn.question}
                        </p>
                        {turn.answer.trim() && (
                          <div className="flex flex-col gap-1 rounded-lg border border-border-subtle bg-surface-inset p-2.5">
                            <span className="font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
                              CANDIDATE SUMMARY
                            </span>
                            <p className="text-xs leading-relaxed text-text-secondary">
                              {turn.answer}
                            </p>
                          </div>
                        )}
                        {turn.followUpQuestion?.trim() && (
                          <div className="space-y-1.5 border-l-2 border-accent/35 pl-3">
                            <span className="font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
                              ADAPTIVE FOLLOW-UP
                            </span>
                            <p className="text-xs leading-relaxed text-text-primary">
                              {turn.followUpQuestion}
                            </p>
                            {turn.followUpAnswer?.trim() && (
                              <p className="text-xs leading-relaxed text-text-secondary">
                                {turn.followUpAnswer}
                              </p>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  }

                  const isFollowUpStage =
                    turn.stage === "streaming-followup" ||
                    turn.stage === "awaiting-followup";

                  return (
                    <article
                      key={turn.id}
                      className="flex flex-col gap-3 rounded-xl border border-accent/50 bg-surface-elevated p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden
                            className="h-2 w-2 rounded-full bg-accent"
                          />
                          <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-accent-text">
                            TURN {turn.index} ·{" "}
                            {isFollowUpStage
                              ? "ADAPTIVE FOLLOW-UP"
                              : "ACTIVE QUESTION"}
                          </span>
                        </div>
                        <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
                          {formatMockElapsed(elapsedMs)} ELAPSED
                        </span>
                      </div>

                      {turn.question ? (
                        <p className="text-sm leading-relaxed text-text-primary">
                          {turn.question}
                        </p>
                      ) : (
                        <div className="space-y-2 py-1" aria-busy="true">
                          <div className="h-3.5 w-5/6 animate-skeleton rounded" />
                          <div className="h-3.5 w-2/3 animate-skeleton rounded" />
                        </div>
                      )}

                      {turn.tags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {turn.tags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded border border-border-subtle bg-surface-overlay px-2 py-0.5 font-mono text-[10px] uppercase text-text-secondary"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}

                      {isFollowUpStage && (
                        <div className="space-y-2.5 border-t border-border-subtle pt-3">
                          {turn.answer.trim() && (
                            <div className="flex flex-col gap-1 rounded-lg border border-border-subtle bg-surface-inset p-2.5">
                              <span className="font-mono text-[10px] uppercase tracking-wider text-text-tertiary">
                                YOUR ANSWER
                              </span>
                              <p className="text-xs leading-relaxed text-text-secondary">
                                {turn.answer}
                              </p>
                            </div>
                          )}
                          <div className="space-y-1.5 rounded-lg border border-accent/35 bg-accent-muted/40 p-3">
                            <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-accent-text">
                              INTERVIEWER FOLLOW-UP
                            </span>
                            {turn.followUpQuestion ? (
                              <p className="text-sm leading-relaxed text-text-primary">
                                {turn.followUpQuestion}
                              </p>
                            ) : (
                              <div className="flex items-center gap-2 text-xs text-text-secondary">
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-text" />
                                <span>
                                  Crafting an adaptive follow-up question…
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}

                {/* Post-Session Debrief Card */}
                {(status === "debriefing" || status === "completed") && (
                  <section
                    aria-label="Mock interview debrief"
                    className="space-y-3 rounded-xl border border-accent/35 bg-surface-elevated p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ClipboardCheck
                          className="h-4 w-4 text-accent-text"
                          aria-hidden
                        />
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-text-primary">
                          Automatic Session Debrief
                        </h3>
                        <span className="rounded border border-accent/30 bg-accent-muted px-1.5 py-0.5 font-mono text-[10px] text-accent-text">
                          Practice
                        </span>
                      </div>
                      {archivedSessionId && onOpenNotes && (
                        <button
                          type="button"
                          onClick={onOpenNotes}
                          className="text-xs font-medium text-accent-text underline underline-offset-4 hover:text-accent cursor-pointer"
                        >
                          View in Notes &amp; History →
                        </button>
                      )}
                    </div>

                    {status === "debriefing" ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-2 text-xs text-text-secondary">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-text" />
                          <span>
                            Generating structured grounding &amp; delivery
                            feedback…
                          </span>
                        </div>
                        {debriefStreamingText && (
                          <div className="prose prose-invert prose-sm max-w-none text-xs leading-relaxed text-text-secondary">
                            <SafeMarkdown>{debriefStreamingText}</SafeMarkdown>
                          </div>
                        )}
                      </div>
                    ) : debrief ? (
                      <div className="space-y-3">
                        {debrief.keyMoments.length > 0 && (
                          <div className="rounded-lg border border-border-subtle bg-surface-inset p-3">
                            <h4 className="mb-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                              Key Moments
                            </h4>
                            <ul className="space-y-1.5 text-xs text-text-primary">
                              {debrief.keyMoments.map((item, idx) => (
                                <li
                                  key={`${idx}-${item.slice(0, 20)}`}
                                  className="flex items-start gap-2"
                                >
                                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                                  <span>{item}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <div className="rounded-lg border border-border-subtle bg-surface-inset p-3">
                            <h4 className="mb-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-accent-text">
                              Strengths
                            </h4>
                            <ul className="space-y-1.5 text-xs text-text-secondary">
                              {debrief.strengths.map((item, idx) => (
                                <li key={`${idx}-${item.slice(0, 20)}`}>
                                  • {item}
                                </li>
                              ))}
                            </ul>
                          </div>
                          <div className="rounded-lg border border-border-subtle bg-surface-inset p-3">
                            <h4 className="mb-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-warning">
                              Gaps &amp; Next Focus
                            </h4>
                            <ul className="space-y-1.5 text-xs text-text-secondary">
                              {debrief.gaps.map((item, idx) => (
                                <li key={`${idx}-${item.slice(0, 20)}`}>
                                  • {item}
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                        {debrief.followUpItems.length > 0 && (
                          <div className="rounded-lg border border-border-subtle bg-surface-inset p-3">
                            <h4 className="mb-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                              Follow-Up Items
                            </h4>
                            <ul className="space-y-1 text-xs text-text-secondary">
                              {debrief.followUpItems.map((item, idx) => (
                                <li key={`${idx}-${item.text.slice(0, 20)}`}>
                                  ☐ {item.text}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-text-secondary">
                        Mock session saved under Notes &amp; History with a
                        Practice label.
                      </p>
                    )}
                  </section>
                )}
              </>
            )}
          </div>

          {/* Bottom-Anchored Recessed Answer Composer */}
          <div className="flex shrink-0 flex-col gap-2.5 border-t border-border-subtle bg-surface-raised p-3">
            {askMic.error && (
              <div
                role="alert"
                className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning"
              >
                {askMic.error}
              </div>
            )}

            <textarea
              ref={textareaRef}
              aria-label="Mock interview answer"
              value={answerDraft}
              onChange={(e) => setAnswerDraft(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              disabled={status !== "in-progress" || isInterviewerStreaming}
              placeholder={
                status === "in-progress"
                  ? activeTurn?.stage === "awaiting-followup"
                    ? "Answer the adaptive follow-up, or click Next Question to move on..."
                    : `Type your ${roundType.toLowerCase()} response, or use Mic Answer to dictate...`
                  : "Start a mock session above to answer interviewer questions..."
              }
              rows={3}
              className="w-full resize-none rounded-lg border border-border-subtle bg-surface-inset p-3 text-xs leading-relaxed text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Kbd keys={["⌘", "↵"]} size="xs" />
                <span className="text-[11px] text-text-tertiary">
                  to submit
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {status === "in-progress" && activeTurn && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleSkipOrNextQuestion()}
                    className="h-8 gap-1.5 px-2.5 text-xs text-text-secondary hover:text-text-primary"
                  >
                    <SkipForward className="h-3.5 w-3.5" aria-hidden />
                    <span>
                      {activeTurn.index >= questionCount
                        ? "Finish Round"
                        : "Next Question"}
                    </span>
                  </Button>
                )}

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={status !== "in-progress" || isInterviewerStreaming}
                  onClick={() => void handleToggleMic()}
                  className={cn(
                    "h-8 gap-1.5 px-3 text-xs",
                    askMic.isActive &&
                      "border-destructive/40 bg-destructive-muted text-destructive hover:bg-destructive/20",
                  )}
                >
                  {askMic.isActive ? (
                    <>
                      <MicOff className="h-3.5 w-3.5" aria-hidden />
                      <span>Stop Mic</span>
                    </>
                  ) : (
                    <>
                      <Mic className="h-3.5 w-3.5" aria-hidden />
                      <span>Mic Answer</span>
                    </>
                  )}
                </Button>

                <Button
                  type="button"
                  size="sm"
                  disabled={!canSubmitAnswer}
                  onClick={() => void handleSubmitAnswer()}
                  className="h-8 gap-1.5 bg-accent px-3.5 text-xs font-semibold text-accent-foreground hover:bg-accent-hover disabled:opacity-50"
                >
                  <span>Submit Answer</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Button>
              </div>
            </div>
          </div>
        </section>

        {/* Right Panel (45%): COPILOT GROUNDING PREVIEW & ROUND PROGRESS */}
        <section
          aria-label="Copilot grounding preview and round progress"
          className="flex min-h-0 flex-1 flex-col gap-3 lg:w-[45%] lg:flex-none"
        >
          {/* Top Card: COPILOT GROUNDING PREVIEW */}
          <div
            className={cn(
              "flex min-h-[220px] flex-1 flex-col overflow-hidden rounded-xl border border-border-default bg-surface-raised transition-opacity duration-150",
              !hintsEnabled && "opacity-65",
            )}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-border-subtle px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Sparkles
                  className="h-3.5 w-3.5 text-accent-text"
                  aria-hidden
                />
                <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-text-secondary">
                  COPILOT GROUNDING PREVIEW
                </span>
              </div>
              <div className="flex items-center gap-2">
                {hintLatencyMs !== null && (
                  <span
                    className="font-mono text-[11px] font-medium tabular-nums text-accent-text"
                    title="Response latency"
                  >
                    {(hintLatencyMs / 1000).toFixed(1)}s
                  </span>
                )}
                {isHintLoading ? (
                  <button
                    type="button"
                    aria-label="Stop hint preview"
                    onClick={() => {
                      hintAbortRef.current?.abort();
                      hintAbortRef.current = null;
                      setIsHintLoading(false);
                    }}
                    className="rounded p-1 text-text-tertiary hover:bg-surface-overlay hover:text-text-primary cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-current" aria-hidden />
                  </button>
                ) : (
                  activePromptForHint &&
                  hintsEnabled && (
                    <button
                      type="button"
                      aria-label="Regenerate hint preview"
                      title="Regenerate Copilot hint preview"
                      onClick={() =>
                        void runHintPreview(
                          activePromptForHint.key,
                          activePromptForHint.text,
                        )
                      }
                      className="rounded p-1 text-text-tertiary hover:bg-surface-overlay hover:text-text-primary cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden />
                    </button>
                  )
                )}
              </div>
            </div>

            <div className="custom-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-text-secondary">
                  Grounded in{" "}
                  <span className="font-medium text-text-primary">
                    {groundingSourceLabel}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!hintContent.trim()}
                  onClick={() => void handleSaveHintNote()}
                  className="h-7 gap-1.5 px-2.5 text-xs"
                >
                  {hintSaved ? (
                    <>
                      <Check
                        className="h-3.5 w-3.5 text-accent-text"
                        aria-hidden
                      />
                      <span className="text-accent-text">Saved</span>
                    </>
                  ) : (
                    <>
                      <BookmarkPlus className="h-3.5 w-3.5" aria-hidden />
                      <span>Save note</span>
                    </>
                  )}
                </Button>
              </div>

              {!hintsEnabled ? (
                <div className="rounded-lg border border-border-subtle bg-surface-inset p-3.5 text-xs leading-relaxed text-text-tertiary">
                  Copilot Hints are paused. Toggle{" "}
                  <span className="font-medium text-text-secondary">
                    Copilot Hints
                  </span>{" "}
                  above to preview how your active Copilot prompt and response
                  style ground answers in your resume.
                </div>
              ) : hintError ? (
                <div
                  role="alert"
                  className="rounded-lg border border-destructive/30 bg-destructive-muted p-3 text-xs text-destructive"
                >
                  {hintError}
                </div>
              ) : isHintLoading && !hintContent ? (
                <div className="space-y-2.5 rounded-lg border border-border-subtle bg-surface-elevated p-3.5">
                  <div className="flex items-center gap-2 text-xs text-text-secondary">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-text" />
                    <span>Running active Copilot prompt &amp; style…</span>
                  </div>
                  <div className="space-y-2" aria-hidden>
                    <div className="h-3 w-4/5 animate-skeleton rounded" />
                    <div className="h-3 w-full animate-skeleton rounded" />
                    <div className="h-3 w-3/4 animate-skeleton rounded" />
                  </div>
                </div>
              ) : hintContent ? (
                <div className="rounded-lg border border-border-subtle bg-surface-elevated p-3.5">
                  <div className="prose prose-invert prose-sm max-w-none text-xs leading-relaxed text-text-primary">
                    <SafeMarkdown>{hintContent}</SafeMarkdown>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-border-subtle pt-2 font-mono text-[10px] text-text-tertiary">
                    <span>Style: {styleSummaryLabel}</span>
                    <span>Practice preview</span>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-border-subtle bg-surface-inset p-3.5 text-xs leading-relaxed text-text-tertiary">
                  Start a mock question to preview Copilot grounding, resume
                  citations, tone ({styleSummaryLabel}), and response latency
                  without affecting your live Copilot session.
                </div>
              )}
            </div>
          </div>

          {/* Bottom Card: ROUND PROGRESS */}
          <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-border-default bg-surface-raised p-3.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-text-secondary">
                ROUND PROGRESS
              </span>
              <span className="font-mono text-[10px] tabular-nums text-text-tertiary">
                {progressPercent}% COMPLETE
              </span>
            </div>

            <div className="max-h-[210px] divide-y divide-border-subtle/60 overflow-y-auto custom-scrollbar">
              {Array.from({ length: questionCount }).map((_, idx) => {
                const qNum = idx + 1;
                const turn = turns[idx];
                const isDone = turn?.stage === "completed";
                const isCurrent = Boolean(turn && turn.stage !== "completed");
                const label = turn?.topicLabel
                  ? `Q${qNum} · ${turn.topicLabel}`
                  : `Q${qNum} · ${roundType} Prompt`;

                return (
                  <div
                    key={qNum}
                    className={cn(
                      "flex items-center justify-between gap-2 py-1.5",
                      isCurrent && "-mx-2 rounded bg-surface-elevated px-2",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {isDone ? (
                        <CheckCircle2
                          className="h-3.5 w-3.5 shrink-0 text-accent-text"
                          aria-hidden
                        />
                      ) : isCurrent ? (
                        <span
                          aria-hidden
                          className="mx-0.5 h-2 w-2 shrink-0 rounded-full bg-accent"
                        />
                      ) : (
                        <Circle
                          className="h-3.5 w-3.5 shrink-0 text-text-tertiary/50"
                          aria-hidden
                        />
                      )}
                      <span
                        className={cn(
                          "truncate text-xs",
                          isCurrent
                            ? "font-medium text-text-primary"
                            : "text-text-secondary",
                        )}
                      >
                        {label}
                      </span>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 font-mono text-[10px] uppercase",
                        isDone || isCurrent
                          ? "text-accent-text"
                          : "text-text-tertiary/60",
                      )}
                    >
                      {isDone ? "COMPLETED" : isCurrent ? "ACTIVE" : "UPCOMING"}
                    </span>
                  </div>
                );
              })}

              <div className="flex items-center justify-between gap-2 pt-1.5">
                <div className="flex min-w-0 items-center gap-2">
                  <ClipboardCheck
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      status === "completed"
                        ? "text-accent-text"
                        : "text-text-tertiary/60",
                    )}
                    aria-hidden
                  />
                  <span className="truncate text-xs text-text-secondary">
                    Automatic Session Debrief
                  </span>
                </div>
                <span
                  className={cn(
                    "shrink-0 font-mono text-[10px] uppercase",
                    status === "completed"
                      ? "text-accent-text"
                      : status === "debriefing"
                        ? "text-info"
                        : "text-text-tertiary/60",
                  )}
                >
                  {status === "completed"
                    ? "SAVED"
                    : status === "debriefing"
                      ? "GENERATING"
                      : "AUTO"}
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
