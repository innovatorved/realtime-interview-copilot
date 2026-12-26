import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompactAskComposer } from "@/components/compact/CompactAskComposer";
import { CompactToolbar } from "@/components/compact/CompactToolbar";
import { LoadingDots } from "@/components/compact/LoadingDots";
import { Button, IconButton } from "@/components/ui/button";
import { FLAGS } from "@/lib/types";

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
