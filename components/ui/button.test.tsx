import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompactAskComposer } from "@/components/compact/CompactAskComposer";
import { CompactToolbar } from "@/components/compact/CompactToolbar";
import { LoadingDots } from "@/components/compact/LoadingDots";
import { TurnStepper } from "@/components/copilot/TurnStepper";
import { TranscriptionCard } from "@/components/copilot/TranscriptionCard";
import {
  ActionButton,
  Button,
  buttonVariants,
  IconButton,
} from "@/components/ui/button";
import { formatAriaKeyShortcuts } from "@/components/ui/Kbd";
import { FLAGS } from "@/lib/types";
import { cn } from "@/lib/utils";

describe("Button and IconButton accessible name enforcement", () => {
  it("renders IconButton with type='button', icon size classes, and aria-label", () => {
    const html = renderToStaticMarkup(
      <IconButton aria-label="Close dialog">
        <span aria-hidden="true">×</span>
      </IconButton>,
    );

    assert.match(html, /type="button"/);
    assert.match(html, /aria-label="Close dialog"/);
    assert.match(html, /\bh-8 w-8\b/);
  });

  it("allows IconButton and icon-sized Button with aria-labelledby", () => {
    const html = renderToStaticMarkup(
      <>
        <IconButton aria-labelledby="close-label">
          <span aria-hidden="true">×</span>
        </IconButton>
        <Button size="icon" aria-labelledby="menu-label">
          <span aria-hidden="true">≡</span>
        </Button>
      </>,
    );

    assert.match(html, /aria-labelledby="close-label"/);
    assert.match(html, /aria-labelledby="menu-label"/);
  });

  it("enforces compile-time accessible labels on size='icon' Button and IconButton", () => {
    // Type-level assertions checked by `bunx tsc -p tsconfig.json --noEmit`.
    const typeChecks = () => {
      // @ts-expect-error size="icon" requires aria-label or aria-labelledby
      const missingOnButton = <Button size="icon">×</Button>;
      // @ts-expect-error IconButton requires aria-label or aria-labelledby
      const missingOnIconButton = <IconButton>×</IconButton>;
      const validStandard = <Button size="sm">Save</Button>;
      return [missingOnButton, missingOnIconButton, validStandard];
    };

    assert.equal(typeof typeChecks, "function");
  });
});

describe("ActionButton accessible name, description, and shortcut semantics", () => {
  it("composes accessible name from label + sr-only labelContext without aria-label", () => {
    const html = renderToStaticMarkup(
      <ActionButton
        variant="ghost"
        size="sm"
        label="Export .md"
        labelContext="transcript as Markdown"
        labelVisibility="sm"
      />,
    );

    assert.doesNotMatch(html, /aria-label=/);
    assert.match(
      html,
      /<span class="sr-only sm:not-sr-only">Export \.md<\/span>/,
    );
    assert.match(html, /<span class="sr-only"> transcript as Markdown<\/span>/);
  });

  it("wires description via aria-describedby to a sibling sr-only node outside <button>", () => {
    const html = renderToStaticMarkup(
      <ActionButton
        label="System · Interviewer"
        description="Interviewer system audio is on. Click to pause."
        aria-describedby="external-error"
        aria-pressed={true}
      />,
    );

    const describedByMatch = html.match(/aria-describedby="([^"]+)"/);
    assert.ok(describedByMatch, "expected aria-describedby attribute");
    const ids = describedByMatch[1].split(" ");
    assert.equal(ids.length, 2);
    assert.equal(ids[0], "external-error");

    const descId = ids[1];
    // Ensure the description span is outside </button> so it does not pollute the button's accessible name.
    const buttonCloseIdx = html.indexOf("</button>");
    const descSpanIdx = html.indexOf(`id="${descId}"`);
    assert.ok(buttonCloseIdx > 0 && descSpanIdx > buttonCloseIdx);
    assert.match(
      html,
      new RegExp(
        `<span id="${descId}" class="sr-only">Interviewer system audio is on\\. Click to pause</span>`,
      ),
    );
  });

  it("renders Kbd outside icon-only <button>, sets aria-keyshortcuts, and includes shortcut in title and description", () => {
    const html = renderToStaticMarkup(
      <ActionButton
        variant="ghost"
        size="icon"
        label="Voice input"
        labelVisibility="sr-only"
        description="Tap to start recording, hold to push-to-talk"
        shortcut={["Ctrl", "Space"]}
        onPointerDown={() => {}}
        aria-pressed={false}
      />,
    );

    assert.doesNotMatch(html, /aria-label=/);
    assert.match(html, /aria-keyshortcuts="Control\+Space"/);
    assert.match(html, /title="Voice input \(Ctrl\+Space\)"/);
    assert.match(
      html,
      /<button[^>]*>.*<span class="sr-only">Voice input<\/span>.*<\/button>/,
    );

    // Kbd must appear after </button> so visible keycaps never collide with an icon-only button's name.
    const buttonCloseIdx = html.indexOf("</button>");
    const kbdIdx = html.indexOf("<kbd");
    assert.ok(buttonCloseIdx > 0 && kbdIdx > buttonCloseIdx);

    // Description must include the spoken shortcut for ATs with uneven aria-keyshortcuts support.
    assert.match(
      html,
      /Tap to start recording, hold to push-to-talk\. Shortcut: Control \+ Space/,
    );
  });

  it("formats WAI-ARIA aria-keyshortcuts across macOS and non-macOS", () => {
    assert.equal(
      formatAriaKeyShortcuts(["Ctrl", "Space"], { isMac: false }),
      "Control+Space",
    );
    assert.equal(
      formatAriaKeyShortcuts(["Ctrl", "Space"], { isMac: true }),
      "Control+Space",
    );
    assert.equal(
      formatAriaKeyShortcuts(["Mod", "Shift", "1"], { isMac: false }),
      "Control+Shift+1",
    );
    assert.equal(
      formatAriaKeyShortcuts(["Mod", "Shift", "1"], { isMac: true }),
      "Meta+Shift+1",
    );
  });

  it("rejects aria-label and aria-labelledby overrides on ActionButton at compile time", () => {
    // Type-level assertions checked by `bun x tsc -p tsconfig.json --noEmit`.
    const typeChecks = () => {
      const validLabeled = (
        <ActionButton
          label="Export .md"
          labelContext="transcript as Markdown"
        />
      );
      const invalidAriaLabel = (
        // @ts-expect-error ActionButton forbids aria-label overrides
        <ActionButton
          label="Export .md"
          aria-label="Export transcript as Markdown"
        />
      );
      const invalidAriaLabelledBy = (
        // @ts-expect-error ActionButton forbids aria-labelledby overrides
        <ActionButton label="Export .md" aria-labelledby="other-label" />
      );
      return [validLabeled, invalidAriaLabel, invalidAriaLabelledBy];
    };

    assert.equal(typeof typeChecks, "function");
  });

  it("renders TranscriptionCard Export .md button with visible label leading accessible name", () => {
    const html = renderToStaticMarkup(
      <TranscriptionCard
        transcriptionBoxRef={{ current: null }}
        segments={[
          {
            id: "1",
            text: "Walk me through your system design.",
            words: [],
            startTime: 0,
            endTime: 1,
            speaker: 0,
            speakerRole: "interviewer",
            timestamp: new Date().toISOString(),
            isFinal: true,
          },
        ]}
        onClear={() => {}}
      />,
    );

    assert.doesNotMatch(html, /aria-label="Export transcript as Markdown"/);
    assert.match(
      html,
      /<span class="sr-only sm:not-sr-only">Export \.md<\/span><span class="sr-only"> transcript as Markdown<\/span>/,
    );
  });
});

describe("Compact accessibility semantics", () => {
  it("marks LoadingDots as aria-hidden='true'", () => {
    const html = renderToStaticMarkup(<LoadingDots />);
    assert.match(html, /aria-hidden="true"/);
  });

  it("renders CompactAskComposer with aria-label='Send' and hidden icons", () => {
    const html = renderToStaticMarkup(
      <CompactAskComposer
        askInput="How do I scale this?"
        setAskInput={() => {}}
        askInputRef={{ current: null }}
        attachedImages={[]}
        removeImageAt={() => {}}
        clearAttachedImages={() => {}}
        maxImages={3}
        chat={
          {
            messages: [],
            isStreaming: false,
            reset: () => {},
          } as unknown as Parameters<typeof CompactAskComposer>[0]["chat"]
        }
        askMic={
          {
            state: "idle",
            level: 0,
            error: null,
          } as unknown as Parameters<typeof CompactAskComposer>[0]["askMic"]
        }
        ptt={
          {
            isTapLocked: false,
            pointerHandlers: {},
            keyboardHandlers: {},
          } as unknown as Parameters<typeof CompactAskComposer>[0]["ptt"]
        }
        isLoading={false}
        setOutputMode={() => {}}
        submitAskInput={() => {}}
      />,
    );

    assert.match(html, /type="submit"[^>]*aria-label="Send"/);
    assert.match(html, /<svg[^>]*aria-hidden="true"/);
  });

  it("renders CompactToolbar with dynamic aria-label and aria-expanded states", () => {
    const baseProps = {
      askMic: {
        state: "idle",
        level: 0,
        error: null,
      } as unknown as Parameters<typeof CompactToolbar>[0]["askMic"],
      ptt: {
        isTapLocked: false,
        pointerHandlers: {},
        keyboardHandlers: {},
      } as unknown as Parameters<typeof CompactToolbar>[0]["ptt"],
      isLoading: false,
      activeFlag: null,
      transcribedText: "Tell me about distributed caching",
      attachedImages: [],
      maxImages: 3,
      isElectron: true,
      isCapturing: false,
      askMode: true,
      showContext: true,
      hasOutput: true,
      outputCollapsed: false,
      canSave: true,
      autoAnswer: false,
      autoAnswerStatus: "off" as const,
      onToggleAutoAnswer: () => {},
      onGenerate: () => {},
      onStop: () => {},
      onCaptureScreen: () => {},
      onToggleAskMode: () => {},
      onToggleContext: () => {},
      onToggleOutputCollapsed: () => {},
      onSave: () => {},
      onClearTranscription: () => {},
      onClearAll: () => {},
    };

    const idleHtml = renderToStaticMarkup(<CompactToolbar {...baseProps} />);
    assert.match(idleHtml, /aria-label="Answer"/);
    assert.match(idleHtml, /aria-label="Summary"/);
    assert.match(idleHtml, /aria-label="Hide Ask AI"[^>]*aria-expanded="true"/);
    assert.match(
      idleHtml,
      /aria-label="Hide context"[^>]*aria-expanded="true"/,
    );
    assert.match(idleHtml, /aria-label="Hide answer"[^>]*aria-expanded="true"/);

    const loadingHtml = renderToStaticMarkup(
      <CompactToolbar
        {...baseProps}
        isLoading
        activeFlag={FLAGS.COPILOT}
        outputCollapsed
      />,
    );
    assert.match(loadingHtml, /aria-label="Stop generating answer"/);
    assert.match(
      loadingHtml,
      /aria-label="Show answer"[^>]*aria-expanded="false"/,
    );
  });
});

describe("WCAG 2.2 SC 2.5.8 minimum 24x24px target sizes", () => {
  it("enforces min-h-6 min-w-6 and defines icon-sm (h-6 w-6) in buttonVariants", () => {
    const iconSm = buttonVariants({ size: "icon-sm" });
    assert.match(iconSm, /\bmin-h-6\b/);
    assert.match(iconSm, /\bmin-w-6\b/);
    assert.match(iconSm, /\bh-6\b/);
    assert.match(iconSm, /\bw-6\b/);

    for (const size of ["default", "sm", "icon", "icon-sm"] as const) {
      const classes = buttonVariants({ size });
      assert.match(classes, /\bmin-h-6\b/);
      assert.match(classes, /\bmin-w-6\b/);
    }
  });

  it("preserves min-h-6 min-w-6 floor even when a caller passes h-5 w-5", () => {
    const merged = cn(
      buttonVariants({ size: "icon-sm", className: "h-5 w-5" }),
    );
    assert.match(merged, /\bmin-h-6\b/);
    assert.match(merged, /\bmin-w-6\b/);

    const html = renderToStaticMarkup(
      <Button size="icon-sm" className="h-5 w-5" aria-label="Compact action">
        x
      </Button>,
    );
    assert.match(html, /\bmin-h-6\b/);
    assert.match(html, /\bmin-w-6\b/);
  });

  it("renders TurnStepper compact and standard buttons with min-h-6 min-w-6 and focus rings", () => {
    const compactHtml = renderToStaticMarkup(
      <TurnStepper
        turnsCount={3}
        activeTurnIndex={1}
        canGoPrev
        canGoNext
        onPrev={() => {}}
        onNext={() => {}}
        compact
      />,
    );
    const compactButtons = compactHtml.match(/<button\b[^>]*>/g) ?? [];
    assert.equal(compactButtons.length, 2);
    for (const btn of compactButtons) {
      assert.match(btn, /\bmin-h-6\b/);
      assert.match(btn, /\bmin-w-6\b/);
      assert.match(btn, /\bfocus-visible:ring-2\b/);
    }

    const standardHtml = renderToStaticMarkup(
      <TurnStepper
        turnsCount={3}
        activeTurnIndex={1}
        canGoPrev
        canGoNext
        onPrev={() => {}}
        onNext={() => {}}
      />,
    );
    const standardButtons = standardHtml.match(/<button\b[^>]*>/g) ?? [];
    assert.equal(standardButtons.length, 2);
    for (const btn of standardButtons) {
      assert.match(btn, /\bmin-h-6\b/);
      assert.match(btn, /\bmin-w-6\b/);
      assert.match(btn, /\bfocus-visible:ring-2\b/);
    }
  });
});
