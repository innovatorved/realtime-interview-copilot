import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompactAskComposer } from "@/components/compact/CompactAskComposer";
import { CompactToolbar } from "@/components/compact/CompactToolbar";
import { LoadingDots } from "@/components/compact/LoadingDots";
import { TurnStepper } from "@/components/copilot/TurnStepper";
import { Button, buttonVariants, IconButton } from "@/components/ui/button";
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
