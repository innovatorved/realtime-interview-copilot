import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AskListeningBanner } from "@/components/ask/AskListeningBanner";
import { LoadingDots } from "@/components/compact/LoadingDots";
import { AutoAnswerToggle } from "@/components/copilot/AutoAnswerToggle";
import { TranscriptionCard } from "@/components/copilot/TranscriptionCard";
import { ChatThread } from "@/components/ui/ChatThread";
import type { useAskMic } from "@/hooks/useAskMic";
import type { useMicPushToTalk } from "@/hooks/useMicPushToTalk";

describe("reduced-motion static fallback classes on shared indicators", () => {
  it("LoadingDots disables bounce under reduced motion while staying full opacity and aria-hidden", () => {
    const html = renderToStaticMarkup(<LoadingDots color="bg-accent" />);
    assert.match(html, /aria-hidden="true"/);
    const dotMatches = html.match(/animate-bounce/g) ?? [];
    const reduceMatches = html.match(/motion-reduce:animate-none/g) ?? [];
    const opacityMatches = html.match(/motion-reduce:opacity-100/g) ?? [];
    assert.equal(dotMatches.length, 3);
    assert.equal(reduceMatches.length, 3);
    assert.equal(opacityMatches.length, 3);
  });

  it("ChatThread TypingIndicator and CursorBlink stay statically visible under reduced motion", () => {
    const typingHtml = renderToStaticMarkup(
      <ChatThread
        messages={[
          {
            id: "a1",
            role: "assistant",
            text: "",
            ts: 1,
            pending: true,
          },
        ]}
      />,
    );
    assert.match(typingHtml, /role="status"/);
    assert.match(typingHtml, /aria-label="Assistant typing"/);
    assert.equal(
      (typingHtml.match(/motion-reduce:animate-none/g) ?? []).length,
      3,
    );
    assert.equal(
      (typingHtml.match(/motion-reduce:opacity-100/g) ?? []).length,
      3,
    );

    const streamingHtml = renderToStaticMarkup(
      <ChatThread
        messages={[
          {
            id: "a2",
            role: "assistant",
            text: "Working on it",
            ts: 2,
            pending: true,
          },
        ]}
      />,
    );
    assert.match(
      streamingHtml,
      /animate-recording-pulse[^"]*motion-reduce:animate-none[^"]*motion-reduce:opacity-100/,
    );
  });

  it("TranscriptionCard uses motion-safe pulse and distinct static glyph when recording", () => {
    const liveHtml = renderToStaticMarkup(
      <TranscriptionCard
        transcriptionBoxRef={{ current: null }}
        segments={[]}
        isRecording
        onClear={() => {}}
      />,
    );
    assert.match(liveHtml, /\bmotion-safe:animate-recording-pulse\b/);
    assert.match(liveHtml, /data-status="recording"/);
    assert.match(liveHtml, /data-glyph="radio"/);

    const idleHtml = renderToStaticMarkup(
      <TranscriptionCard
        transcriptionBoxRef={{ current: null }}
        segments={[]}
        isRecording={false}
        onClear={() => {}}
      />,
    );
    assert.doesNotMatch(idleHtml, /animate-recording-pulse/);
    assert.match(idleHtml, /data-status="off"/);
    assert.match(idleHtml, /data-glyph="circle"/);
  });

  it("AutoAnswerToggle distinguishes thinking and speaking states via motion-safe pulse and distinct glyphs", () => {
    const thinkingHtml = renderToStaticMarkup(
      <AutoAnswerToggle enabled status="thinking" onToggle={() => {}} />,
    );
    assert.match(thinkingHtml, /\bmotion-safe:animate-pulse\b/);
    assert.match(thinkingHtml, /data-status="thinking"/);
    assert.match(thinkingHtml, /data-glyph="sparkles"/);
    assert.match(thinkingHtml, />Answering</);

    const speakingHtml = renderToStaticMarkup(
      <AutoAnswerToggle enabled status="speaking" onToggle={() => {}} />,
    );
    assert.match(speakingHtml, /\bmotion-safe:animate-pulse\b/);
    assert.match(speakingHtml, /data-status="speaking"/);
    assert.match(speakingHtml, /data-glyph="audio-lines"/);
    assert.match(speakingHtml, />Hearing</);
  });

  it("AskListeningBanner preserves status live region and static beacon cue under reduced motion", () => {
    const askMic = {
      state: "recording",
      level: 0.4,
      transcript: "testing",
      error: null,
    } as unknown as ReturnType<typeof useAskMic>;
    const ptt = {
      isTapLocked: false,
    } as unknown as ReturnType<typeof useMicPushToTalk>;

    const html = renderToStaticMarkup(
      <AskListeningBanner askMic={askMic} ptt={ptt} density="default" />,
    );
    assert.match(html, /role="status"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /motion-reduce:animate-none/);
    assert.match(html, /motion-reduce:ring-destructive\/40/);
  });
});
