import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ScreenshotIntentChips } from "@/components/ask/ScreenshotIntentChips";
import { AnswerRefinementBar } from "@/components/ui/AnswerRefinementBar";
import { ChatThread } from "@/components/ui/ChatThread";
import type { ChatMessage } from "@/hooks/useAskChat";

describe("AnswerRefinementBar", () => {
  it("renders all four refinement chips and the Regenerate button with focus rings and labels", () => {
    const html = renderToStaticMarkup(
      <AnswerRefinementBar
        onRefine={() => {}}
        onRegenerate={() => {}}
        canRegenerate
      />,
    );

    assert.match(html, /role="toolbar"/);
    assert.match(html, /aria-label="Refine answer: Shorter"/);
    assert.match(html, /aria-label="Refine answer: Complexity"/);
    assert.match(html, /aria-label="Refine answer: Debug code"/);
    assert.match(html, /aria-label="Refine answer: Edge cases"/);
    assert.match(html, /aria-label="Regenerate answer"/);
    assert.match(html, /Regenerate/);
    assert.match(html, /focus-visible:ring-2/);
    assert.match(html, /data-clickable/);
  });

  it("hides Regenerate when canRegenerate is false", () => {
    const html = renderToStaticMarkup(
      <AnswerRefinementBar
        onRefine={() => {}}
        onRegenerate={() => {}}
        canRegenerate={false}
      />,
    );

    assert.match(html, /Shorter/);
    assert.doesNotMatch(html, /Regenerate/);
  });
});

describe("ScreenshotIntentChips", () => {
  it("renders all four screenshot intent presets and marks the active preset with aria-pressed", () => {
    const html = renderToStaticMarkup(
      <ScreenshotIntentChips
        selectedIntent="debug-error"
        onSelectIntent={() => {}}
      />,
    );

    assert.match(html, /role="group"/);
    assert.match(html, /aria-label="Screenshot analysis intent"/);
    assert.match(
      html,
      /aria-pressed="false"[^>]*aria-label="Screenshot intent: Solve"/,
    );
    assert.match(
      html,
      /aria-pressed="true"[^>]*aria-label="Screenshot intent: Debug error"/,
    );
    assert.match(
      html,
      /aria-pressed="false"[^>]*aria-label="Screenshot intent: Optimize"/,
    );
    assert.match(
      html,
      /aria-pressed="false"[^>]*aria-label="Screenshot intent: Explain"/,
    );
  });
});

describe("ChatThread refinement bar visibility", () => {
  const completedMessages: ChatMessage[] = [
    { id: "u1", role: "user", text: "First question", ts: 1 },
    { id: "a1", role: "assistant", text: "First answer", ts: 2 },
    { id: "u2", role: "user", text: "Second question", ts: 3 },
    { id: "a2", role: "assistant", text: "Second answer", ts: 4 },
  ];

  it("shows refinement chips and Regenerate only once on the latest completed assistant bubble", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        messages={completedMessages}
        onRefine={() => {}}
        onRegenerate={() => {}}
        canRegenerate
      />,
    );

    const toolbars = html.match(/role="toolbar"/g) ?? [];
    assert.equal(toolbars.length, 1);
    assert.match(html, /Regenerate/);
    assert.match(html, /Debug code/);
  });

  it("hides refinement chips and Regenerate while a response is streaming", () => {
    const streamingMessages: ChatMessage[] = [
      ...completedMessages,
      { id: "u3", role: "user", text: "Third question", ts: 5 },
      { id: "a3", role: "assistant", text: "Partial...", ts: 6, pending: true },
    ];

    const html = renderToStaticMarkup(
      <ChatThread
        messages={streamingMessages}
        onRefine={() => {}}
        onRegenerate={() => {}}
        canRegenerate
      />,
    );

    assert.doesNotMatch(html, /role="toolbar"/);
    assert.doesNotMatch(html, /Regenerate/);
  });
});
