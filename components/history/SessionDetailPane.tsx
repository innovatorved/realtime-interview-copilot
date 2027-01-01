"use client";

import {
  Check,
  ChevronDown,
  Copy,
  Download,
  FileDown,
  Loader2,
  Play,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useInterviewContextStore } from "@/components/InterviewContextProvider";
import SafeMarkdown from "@/components/SafeMarkdown";
import { Button } from "@/components/ui/button";
import { createAiObservabilityId } from "@/lib/ai-observability";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { humanizeError, scrubSecrets } from "@/lib/api-errors";
import { copyToClipboard } from "@/lib/browser-utils";
import { getByok } from "@/lib/byok-local";
import {
  buildDebriefPromptMessages,
  COMPACT_CONTEXT_TOKENS,
  isContextLengthError,
  parseDebriefMarkdown,
  type ArchivedSessionSnapshot,
  type SessionDebrief,
} from "@/lib/interview-memory";
import { formatArchivedSessionMarkdown } from "@/lib/history/session-export";
import { streamChatCompletion } from "@/lib/openai-stream";
import { buildContextBlock } from "@/lib/prompt-context";
import { cn } from "@/lib/utils";

interface SessionDetailPaneProps {
  session: ArchivedSessionSnapshot;
  formatRelativeTime: (timestamp: number) => string;
  onResumeSession: (session: ArchivedSessionSnapshot) => void;
  onUpdateDebrief: (
    sessionId: string,
    debrief: SessionDebrief | null,
  ) => Promise<void> | void;
  onRequestDelete: (sessionId: string) => void;
  onExportSession?: (
    format: "markdown" | "pdf",
    session: ArchivedSessionSnapshot,
  ) => void;
  isExporting?: boolean;
}

function formatClock(seconds: number): string {
  const safe = Number.isFinite(seconds) ? seconds : 0;
  const total = Math.max(0, Math.floor(safe));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

function formatTranscriptDuration(
  session: ArchivedSessionSnapshot,
): string | null {
  if (session.segments.length === 0) return null;
  let maxEnd = 0;
  for (const s of session.segments) {
    const candidate = Number.isFinite(s.endTime) ? s.endTime : s.startTime;
    if (candidate > maxEnd) maxEnd = candidate;
  }
  const mins = Math.max(1, Math.round(maxEnd / 60));
  return `${mins}m transcript`;
}

function formatArchiveReason(
  reason: ArchivedSessionSnapshot["reason"],
): string {
  if (reason === "clear-transcript") return "Auto-archived on Clear";
  if (reason === "resume-session") return "Auto-archived on Resume";
  if (reason === "manual") return "Saved session";
  if (reason === "mock-complete") return "Mock Interview Practice";
  return "Auto-archived on New Session";
}

export function buildCopyableSessionText(
  session: ArchivedSessionSnapshot,
): string {
  return formatArchivedSessionMarkdown(session);
}

export function SessionDetailPane({
  session,
  formatRelativeTime,
  onResumeSession,
  onUpdateDebrief,
  onRequestDelete,
  onExportSession,
  isExporting = false,
}: SessionDetailPaneProps) {
  const interviewStore = useInterviewContextStore();
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [debriefError, setDebriefError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setIsGenerating(false);
    setStreamingText("");
    setDebriefError(null);
  }, [session.id]);

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, []);


  const handleCopyTranscript = useCallback(async () => {
    const content = buildCopyableSessionText(session);
    if (!content.trim()) return;
    if (await copyToClipboard(content)) {
      trackAnalyticsEvent("session_transcript_copied", {
        segment_count: session.segments.length,
        turn_count: session.turns.length,
      });
      setCopiedTranscript(true);
      window.setTimeout(() => setCopiedTranscript(false), 1600);
    }
  }, [session]);

  const handleStopDebrief = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setIsGenerating(false);
  }, []);

  const handleGenerateDebrief = useCallback(async () => {
    if (isGenerating) {
      handleStopDebrief();
      return;
    }

    setDebriefError(null);
    setStreamingText("");
    setIsGenerating(true);

    const controller = new AbortController();
    controllerRef.current = controller;

    let acc = "";
    try {
      const cfg = await getByok();
      const o = cfg.openai;
      if (!o?.token || !o.baseUrl || !o.modelName) {
        throw new Error(
          "Configure your OpenAI-compatible API key, base URL, and model in Settings to generate a debrief.",
        );
      }

      const { interviewNotes, resumeText, jobDescription, supportingDocs } =
        interviewStore.getSnapshot();
      const personaPrompt = buildContextBlock({
        existingBg: interviewNotes,
        resumeText,
        jobDescription,
        supportingDocs,
      });

      const buildMessages = (maxContextTokens?: number) =>
        buildDebriefPromptMessages({
          personaPrompt,
          segments: session.segments,
          turns: session.turns,
          askMessages: session.askMessages,
          completion: session.completion,
          maxContextTokens,
        });

      const runStream = (messages: ReturnType<typeof buildMessages>) =>
        streamChatCompletion({
          baseUrl: o.baseUrl,
          apiKey: o.token,
          model: o.modelName,
          messages,
          aiSessionId: `debrief-${session.id}`,
          aiTraceId: createAiObservabilityId("debrief-trace"),
          aiSpanName: "session_debrief_completion",
          signal: controller.signal,
          maxTokens: o.maxTokens,
          reasoningEffort: o.reasoningEffort,
          onDelta: (delta) => {
            acc += delta;
            setStreamingText(acc);
          },
        });

      try {
        await runStream(buildMessages());
      } catch (streamErr) {
        if (acc.length === 0 && isContextLengthError(streamErr)) {
          await runStream(buildMessages(COMPACT_CONTEXT_TOKENS));
        } else {
          throw streamErr;
        }
      }

      if (acc.trim()) {
        const parsed = parseDebriefMarkdown(acc);
        await onUpdateDebrief(session.id, parsed);
        trackAnalyticsEvent("session_debrief_generated", {
          turn_count: session.turns.length,
          segment_count: session.segments.length,
        });
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        return;
      }
      const message = scrubSecrets(humanizeError(err));
      setDebriefError(
        message || "Failed to generate debrief. Please try again.",
      );
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setIsGenerating(false);
        setStreamingText("");
      }
    }
  }, [
    handleStopDebrief,
    interviewStore,
    isGenerating,
    onUpdateDebrief,
    session,
  ]);

  const handleToggleFollowUp = useCallback(
    (index: number) => {
      if (!session.debrief) return;
      const nextItems = session.debrief.followUpItems.map((item, i) =>
        i === index ? { ...item, checked: !item.checked } : item,
      );
      void onUpdateDebrief(session.id, {
        ...session.debrief,
        followUpItems: nextItems,
      });
    },
    [onUpdateDebrief, session.debrief, session.id],
  );

  const isPractice =
    session.sessionKind === "practice" || session.reason === "mock-complete";
  const qaTurnCount = session.turns.filter(
    (t) => t.kind !== "summarizer",
  ).length;
  const durationLabel = formatTranscriptDuration(session);
  const metadataParts = [
    formatArchiveReason(session.reason),
    isPractice && session.practiceMeta?.roundType
      ? session.practiceMeta.roundType
      : null,
    durationLabel,
    qaTurnCount > 0
      ? `${qaTurnCount} Q&A turn${qaTurnCount === 1 ? "" : "s"}`
      : null,
    session.askMessages.length > 0
      ? `${session.askMessages.length} Ask AI message${session.askMessages.length === 1 ? "" : "s"}`
      : null,
  ].filter(Boolean);

  const debrief = session.debrief ?? null;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-4 pb-24 sm:px-7 sm:py-6 md:px-10 md:py-7">
      {/* Reading Header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span
            className={cn(
              "inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium",
              isPractice
                ? "border-accent/30 bg-accent-muted text-accent-text"
                : "border-info/25 bg-info/10 text-info",
            )}
          >
            {isPractice ? "Practice" : "Session"}
          </span>
          <span className="font-mono text-xs text-text-tertiary">
            {formatRelativeTime(session.archivedAt)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="default"
            size="sm"
            className="h-7 gap-1.5 bg-accent text-xs font-semibold text-accent-foreground hover:bg-accent-hover"
            onClick={() => onResumeSession(session)}
          >
            <Play className="h-3 w-3 fill-current" />
            <span>{isPractice ? "New Mock Round" : "Resume Session"}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className={cn(
              "h-7 gap-1.5 border text-xs",
              isGenerating
                ? "border-destructive/30 bg-destructive-muted text-destructive hover:bg-destructive/20"
                : "border-info/25 bg-info/10 text-info hover:bg-info/20",
            )}
            onClick={() => void handleGenerateDebrief()}
          >
            {isGenerating ? (
              <>
                <Square className="h-2.5 w-2.5 fill-current" />
                <span>Stop</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {debrief ? "Regenerate Debrief" : "Generate Debrief"}
                </span>
              </>
            )}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            disabled={isExporting || !onExportSession}
            title="Export this session as Markdown (.md)"
            onClick={() => onExportSession?.("markdown", session)}
          >
            <FileDown className="h-3.5 w-3.5" />
            <span>Export .md</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            disabled={isExporting || !onExportSession}
            title="Export this session as PDF"
            onClick={() => onExportSession?.("pdf", session)}
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export PDF</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            onClick={() => void handleCopyTranscript()}
          >
            {copiedTranscript ? (
              <>
                <Check className="h-3.5 w-3.5 text-accent-text" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy Session</span>
              </>
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs text-destructive hover:bg-destructive-muted hover:text-destructive"
            onClick={() => onRequestDelete(session.id)}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Delete</span>
          </Button>
        </div>
      </header>

      {/* Title & Session Metadata */}
      <div className="space-y-1.5 border-b border-border-subtle pb-5">
        <h1 className="text-xl font-semibold tracking-tight text-text-primary">
          {session.title}
        </h1>
        <p className="text-xs text-text-secondary">
          {metadataParts.join(" · ")}
        </p>
      </div>

      {debriefError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive-muted px-3.5 py-2.5 text-xs text-destructive"
        >
          <span>{debriefError}</span>
          <button
            type="button"
            onClick={() => setDebriefError(null)}
            className="shrink-0 underline underline-offset-2 hover:text-text-primary cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Streaming Debrief Preview */}
      {isGenerating && (
        <section className="rounded-xl border border-info/25 bg-surface-raised p-5 space-y-3">
          <div className="flex items-center gap-2 text-xs font-medium text-info">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>Generating structured interview debrief…</span>
          </div>
          {streamingText && (
            <div className="prose prose-invert prose-sm max-w-none text-xs leading-relaxed text-text-secondary">
              <SafeMarkdown>{streamingText}</SafeMarkdown>
            </div>
          )}
        </section>
      )}

      {/* Structured Debrief Cards */}
      {!isGenerating && debrief && (
        <section className="space-y-4" aria-label="Interview Debrief">
          {debrief.keyMoments.length > 0 && (
            <div className="rounded-xl border border-border-default bg-surface-raised p-5 space-y-3">
              <h2 className="text-sm font-semibold text-text-primary">
                Key Moments
              </h2>
              <ul className="space-y-2.5 text-xs leading-relaxed text-text-primary/90">
                {debrief.keyMoments.map((moment, idx) => (
                  <li
                    key={`${idx}-${moment.slice(0, 24)}`}
                    className="flex items-start gap-2.5"
                  >
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                    <span>{moment}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(debrief.strengths.length > 0 || debrief.gaps.length > 0) && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-border-default bg-surface-raised p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-accent" />
                  <h2 className="text-sm font-semibold text-text-primary">
                    Strengths
                  </h2>
                </div>
                {debrief.strengths.length > 0 ? (
                  <ul className="space-y-2 text-xs leading-relaxed text-text-secondary">
                    {debrief.strengths.map((item, idx) => (
                      <li
                        key={`${idx}-${item.slice(0, 24)}`}
                        className="flex items-start gap-2"
                      >
                        <span className="mt-0.5 text-accent-text">•</span>
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-text-tertiary">
                    No strengths highlighted yet.
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-border-default bg-surface-raised p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-info" />
                  <h2 className="text-sm font-semibold text-text-primary">
                    Gaps
                  </h2>
                </div>
                {debrief.gaps.length > 0 ? (
                  <ul className="space-y-2 text-xs leading-relaxed text-text-secondary">
                    {debrief.gaps.map((item, idx) => (
                      <li
                        key={`${idx}-${item.slice(0, 24)}`}
                        className="flex items-start gap-2"
                      >
                        <span className="mt-0.5 text-info">•</span>
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-text-tertiary">
                    No gaps identified yet.
                  </p>
                )}
              </div>
            </div>
          )}

          {debrief.followUpItems.length > 0 && (
            <div className="rounded-xl border border-border-default bg-surface-raised p-5 space-y-3">
              <h2 className="text-sm font-semibold text-text-primary">
                Follow-Up Items
              </h2>
              <div className="space-y-2.5">
                {debrief.followUpItems.map((item, idx) => (
                  <label
                    key={`${idx}-${item.text.slice(0, 24)}`}
                    className="group flex cursor-pointer items-start gap-3"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(item.checked)}
                      onChange={() => handleToggleFollowUp(idx)}
                      className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border-strong bg-surface-inset accent-accent"
                    />
                    <span
                      className={cn(
                        "text-xs leading-relaxed transition-colors",
                        item.checked
                          ? "text-text-tertiary line-through"
                          : "text-text-primary/90 group-hover:text-text-primary",
                      )}
                    >
                      {item.text}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Empty Debrief Prompt */}
      {!isGenerating && !debrief && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border-default bg-surface-raised/60 px-5 py-4">
          <div className="space-y-0.5">
            <h2 className="text-xs font-semibold text-text-primary">
              No debrief generated yet
            </h2>
            <p className="text-[11px] text-text-tertiary">
              Synthesize Key Moments, Strengths, Gaps, and Follow-Up Items from
              this session.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 gap-1.5 border border-info/25 bg-info/10 text-xs text-info hover:bg-info/20"
            onClick={() => void handleGenerateDebrief()}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Generate Debrief</span>
          </Button>
        </section>
      )}

      {/* Collapsible Full Transcript & Q&A */}
      <section className="overflow-hidden rounded-xl border border-border-default bg-surface-raised">
        <button
          type="button"
          onClick={() => setTranscriptOpen((open) => !open)}
          aria-expanded={transcriptOpen}
          className="flex w-full items-center justify-between px-5 py-3.5 text-left transition-colors hover:bg-surface-overlay cursor-pointer"
        >
          <span className="text-sm font-semibold text-text-primary">
            Full Transcript &amp; Q&amp;A
          </span>
          <ChevronDown
            className={cn(
              "h-4 w-4 text-text-tertiary transition-transform duration-200",
              transcriptOpen && "rotate-180",
            )}
          />
        </button>

        {transcriptOpen && (
          <div className="space-y-5 border-t border-border-subtle px-5 py-4">
            {session.segments.length > 0 && (
              <div className="space-y-3">
                {session.segments.map((seg) => {
                  const isCandidate = seg.speaker === 1;
                  const speakerLabel =
                    typeof seg.speaker === "number"
                      ? isCandidate
                        ? "You"
                        : `Speaker ${seg.speaker + 1}`
                      : null;
                  return (
                    <div key={seg.id} className="flex items-start gap-4">
                      <span className="w-12 shrink-0 pt-0.5 font-mono text-[11px] text-text-tertiary">
                        {formatClock(seg.startTime)}
                      </span>
                      <p className="text-xs leading-relaxed text-text-primary/90">
                        {speakerLabel && (
                          <span
                            className={cn(
                              "mr-1.5 font-semibold",
                              isCandidate
                                ? "text-accent-text"
                                : "text-text-primary",
                            )}
                          >
                            {speakerLabel}:
                          </span>
                        )}
                        {seg.text}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}

            {session.turns.length > 0 && (
              <div
                className={cn(
                  "space-y-3",
                  session.segments.length > 0 &&
                    "border-t border-border-subtle pt-4",
                )}
              >
                <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                  Copilot Q&amp;A Turns ({session.turns.length})
                </h3>
                <div className="space-y-3">
                  {session.turns.map((turn) => (
                    <div
                      key={turn.id}
                      className="rounded-lg border border-border-subtle bg-surface-inset/70 p-3.5 space-y-2"
                    >
                      <p className="text-xs font-medium text-text-primary">
                        {turn.question}
                      </p>
                      <div className="prose prose-invert prose-sm max-w-none text-xs leading-relaxed text-text-secondary">
                        <SafeMarkdown>{turn.answer}</SafeMarkdown>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {session.askMessages.length > 0 && (
              <div
                className={cn(
                  "space-y-3",
                  (session.segments.length > 0 || session.turns.length > 0) &&
                    "border-t border-border-subtle pt-4",
                )}
              >
                <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                  Ask AI Thread ({session.askMessages.length})
                </h3>
                <div className="space-y-2.5">
                  {session.askMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className="rounded-lg border border-border-subtle bg-surface-inset/70 p-3 space-y-1"
                    >
                      <span
                        className={cn(
                          "font-mono text-[10px] font-semibold uppercase",
                          msg.role === "user"
                            ? "text-info"
                            : "text-accent-text",
                        )}
                      >
                        {msg.role === "user" ? "Question" : "Answer"}
                      </span>
                      <div className="prose prose-invert prose-sm max-w-none text-xs leading-relaxed text-text-primary/90">
                        <SafeMarkdown>{msg.text}</SafeMarkdown>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {session.segments.length === 0 &&
              session.turns.length === 0 &&
              session.askMessages.length === 0 &&
              session.completion.trim() && (
                <article className="prose prose-invert prose-sm max-w-none text-xs leading-relaxed text-text-primary">
                  <SafeMarkdown>{session.completion}</SafeMarkdown>
                </article>
              )}
          </div>
        )}
      </section>
    </div>
  );
}
