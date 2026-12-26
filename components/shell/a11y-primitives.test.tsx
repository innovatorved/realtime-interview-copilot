import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppBackdropProvider } from "@/components/AppBackdropContext";
import { OutputCard } from "@/components/copilot/OutputCard";
import { TranscriptionCard } from "@/components/copilot/TranscriptionCard";
import { CopilotSessionProvider } from "@/components/CopilotSessionProvider";
import { PageHeading } from "@/components/shell/PageHeading";
import { MAIN_CONTENT_ID, PageMain } from "@/components/shell/PageMain";
import { focusSkipTarget, SkipLink } from "@/components/shell/SkipLink";
import { TranscriptionProvider } from "@/components/TranscriptionContext";

describe("shell accessibility primitives", () => {
  it("PageMain renders a focusable main landmark with MAIN_CONTENT_ID", () => {
    const html = renderToStaticMarkup(
      <PageMain className="custom-main">Workspace</PageMain>,
    );

    assert.match(html, new RegExp(`<main[^>]*id="${MAIN_CONTENT_ID}"`));
    assert.match(html, /<main[^>]*tabindex="-1"/);
    assert.match(html, /class="[^"]*focus:outline-none[^"]*custom-main[^"]*"/);
    assert.match(html, />Workspace<\/main>/);
  });

  it("PageHeading renders an h1 with optional sr-only class", () => {
    const srHtml = renderToStaticMarkup(
      <PageHeading srOnly>Copilot</PageHeading>,
    );
    assert.match(srHtml, /<h1[^>]*class="[^"]*sr-only[^"]*">Copilot<\/h1>/);

    const visibleHtml = renderToStaticMarkup(
      <PageHeading className="text-sm">Loading workspace</PageHeading>,
    );
    assert.match(
      visibleHtml,
      /<h1[^>]*class="text-sm">Loading workspace<\/h1>/,
    );
    assert.doesNotMatch(visibleHtml, /sr-only/);
  });

  it("SkipLink renders with WCAG G1 and Electron compatibility attributes", () => {
    const html = renderToStaticMarkup(<SkipLink />);

    assert.match(html, new RegExp(`<a[^>]*href="#${MAIN_CONTENT_ID}"`));
    assert.match(html, /data-clickable="true"/);
    assert.match(html, /data-no-drag="true"/);
    assert.match(html, /-webkit-app-region:no-drag/i);
    assert.match(html, /sr-only/);
    assert.match(html, /focus:not-sr-only/);
    assert.match(html, /focus:z-\[60\]/);
    assert.match(html, />Skip to main content<\/a>/);
  });

  it("focusSkipTarget moves focus programmatically to #main-content and returns false when absent", () => {
    let focusedCount = 0;
    let scrolledCount = 0;
    const fakeTarget = {
      focus() {
        focusedCount += 1;
      },
      scrollIntoView() {
        scrolledCount += 1;
      },
    };

    const prevDocument = globalThis.document;
    globalThis.document = {
      getElementById(id: string) {
        return id === MAIN_CONTENT_ID ? fakeTarget : null;
      },
    } as unknown as Document;

    try {
      assert.equal(focusSkipTarget(MAIN_CONTENT_ID), true);
      assert.equal(focusedCount, 1);
      assert.equal(scrolledCount, 1);

      assert.equal(focusSkipTarget("non-existent-id"), false);
      assert.equal(focusedCount, 1);
      assert.equal(scrolledCount, 1);
    } finally {
      globalThis.document = prevDocument;
    }
  });

  it("TranscriptionCard and OutputCard render h2 panel headings", () => {
    const transcriptHtml = renderToStaticMarkup(
      <TranscriptionCard
        transcriptionBoxRef={{ current: null }}
        segments={[]}
        onClear={() => {}}
      />,
    );
    assert.match(
      transcriptHtml,
      /<h2[^>]*>[\s\S]*Live transcript[\s\S]*<\/h2>/,
    );

    const answerHtml = renderToStaticMarkup(
      <AppBackdropProvider>
        <TranscriptionProvider>
          <CopilotSessionProvider>
            <OutputCard onSave={() => true} />
          </CopilotSessionProvider>
        </TranscriptionProvider>
      </AppBackdropProvider>,
    );
    assert.match(answerHtml, /<h2[^>]*>Answer<\/h2>/);

    const summaryHtml = renderToStaticMarkup(
      <AppBackdropProvider>
        <TranscriptionProvider>
          <CopilotSessionProvider>
            <OutputCard onSave={() => true} isSummary />
          </CopilotSessionProvider>
        </TranscriptionProvider>
      </AppBackdropProvider>,
    );
    assert.match(summaryHtml, /<h2[^>]*>[\s\S]*Call summary[\s\S]*<\/h2>/);
  });
});
