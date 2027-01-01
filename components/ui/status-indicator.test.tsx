import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AutoAnswerToggle } from "@/components/copilot/AutoAnswerToggle";
import { TranscriptionCard } from "@/components/copilot/TranscriptionCard";
// Import from settings/constants rather than SettingsPanel to avoid statically
// evaluating @radix-ui/react-dialog before modal.test.tsx installs happy-dom.
import { getSettingsUpdateStatus } from "@/components/settings/constants";
import { getSettingsUpdateMeta } from "@/components/TitleBar";
import {
  STATUS_INDICATOR_GLYPH_NAME,
  STATUS_INDICATOR_ICONS,
  StatusIndicator,
  type StatusIndicatorVariant,
} from "@/components/ui/status-indicator";

function extractSvgInnerMarkup(html: string): string {
  const match = html.match(/<svg\b[^>]*>([\s\S]*?)<\/svg>/);
  assert.ok(match, `Expected <svg> in markup: ${html}`);
  return match[1];
}

describe("StatusIndicator primitive", () => {
  const ALL_VARIANTS: Array<{
    variant: StatusIndicatorVariant;
    label: string;
    expectedColorClass: string;
    expectedGlyph: string;
  }> = [
    {
      variant: "ready",
      label: "Ready",
      expectedColorClass: "text-accent-text",
      expectedGlyph: "check",
    },
    {
      variant: "downloaded",
      label: "Update ready to install",
      expectedColorClass: "text-accent-text",
      expectedGlyph: "check",
    },
    {
      variant: "missing",
      label: "Setup required",
      expectedColorClass: "text-warning",
      expectedGlyph: "triangle-alert",
    },
    {
      variant: "updating",
      label: "Downloading update",
      expectedColorClass: "text-info",
      expectedGlyph: "download",
    },
    {
      variant: "off",
      label: "Off",
      expectedColorClass: "text-text-tertiary",
      expectedGlyph: "circle",
    },
    {
      variant: "listening",
      label: "Listening",
      expectedColorClass: "text-accent-text",
      expectedGlyph: "circle-dot",
    },
    {
      variant: "speaking",
      label: "Hearing speech",
      expectedColorClass: "text-accent-text",
      expectedGlyph: "audio-lines",
    },
    {
      variant: "thinking",
      label: "Generating answer",
      expectedColorClass: "text-info",
      expectedGlyph: "sparkles",
    },
    {
      variant: "recording",
      label: "Recording active",
      expectedColorClass: "text-signal-copilot",
      expectedGlyph: "radio",
    },
  ];

  it("maps every semantic variant to an SVG icon, color token, and sr-only label", () => {
    assert.equal(
      Object.keys(STATUS_INDICATOR_ICONS).length,
      ALL_VARIANTS.length,
    );

    for (const {
      variant,
      label,
      expectedColorClass,
      expectedGlyph,
    } of ALL_VARIANTS) {
      assert.equal(STATUS_INDICATOR_GLYPH_NAME[variant], expectedGlyph);

      const html = renderToStaticMarkup(
        <StatusIndicator variant={variant} label={label} />,
      );

      assert.match(html, new RegExp(`data-status="${variant}"`));
      assert.match(html, new RegExp(`data-glyph="${expectedGlyph}"`));
      assert.match(html, new RegExp(`\\b${expectedColorClass}\\b`));
      assert.match(html, /<svg\b[^>]*aria-hidden="true"/);
      assert.match(html, new RegExp(`<span class="sr-only">${label}</span>`));
      assert.doesNotMatch(html, /^<span\b[^>]*aria-hidden="true"/);
    }
  });

  it("renders distinct SVG shapes for every non-equivalent status pair", () => {
    const shapes = new Map<StatusIndicatorVariant, string>();
    for (const { variant, label } of ALL_VARIANTS) {
      const html = renderToStaticMarkup(
        <StatusIndicator variant={variant} label={label} />,
      );
      shapes.set(variant, extractSvgInnerMarkup(html));
    }

    // SettingsPanel pairs
    assert.notEqual(shapes.get("ready"), shapes.get("missing"));
    assert.notEqual(shapes.get("updating"), shapes.get("downloaded"));
    assert.notEqual(shapes.get("updating"), shapes.get("missing"));

    // TitleBar update states
    assert.notEqual(shapes.get("updating"), shapes.get("downloaded"));

    // AutoAnswerToggle 4-state set: all 4 shapes must be mutually distinct
    const autoAnswerShapes = new Set([
      shapes.get("off"),
      shapes.get("listening"),
      shapes.get("speaking"),
      shapes.get("thinking"),
    ]);
    assert.equal(autoAnswerShapes.size, 4);

    // Live transcript recording vs idle
    assert.notEqual(shapes.get("recording"), shapes.get("off"));
  });

  it("supports decorative mode with aria-hidden='true' and no sr-only text", () => {
    const html = renderToStaticMarkup(
      <StatusIndicator variant="downloaded" decorative size="xs" />,
    );

    assert.match(html, /^<span\b[^>]*aria-hidden="true"/);
    assert.match(html, /data-status="downloaded"/);
    assert.match(html, /data-glyph="check"/);
    assert.doesNotMatch(html, /sr-only/);
  });

  it("respects prefers-reduced-motion via motion-safe animation utilities", () => {
    const subtleHtml = renderToStaticMarkup(
      <StatusIndicator variant="speaking" label="Hearing" pulse="subtle" />,
    );
    const recordingHtml = renderToStaticMarkup(
      <StatusIndicator
        variant="recording"
        label="Recording"
        pulse="recording"
      />,
    );

    assert.match(subtleHtml, /\bmotion-safe:animate-pulse\b/);
    assert.match(recordingHtml, /\bmotion-safe:animate-recording-pulse\b/);
  });

  it("enforces compile-time accessible label or decorative prop", () => {
    // Type-level assertions checked by `bunx tsc -p tsconfig.json --noEmit`.
    const typeChecks = () => {
      // @ts-expect-error StatusIndicator requires either label or decorative={true}
      const missingBoth = <StatusIndicator variant="ready" />;
      const bothSet = (
        // @ts-expect-error decorative={true} cannot be combined with label
        <StatusIndicator variant="ready" decorative label="Ready" />
      );
      const validLabeled = <StatusIndicator variant="ready" label="Ready" />;
      const validDecorative = <StatusIndicator variant="ready" decorative />;
      return [missingBoth, bothSet, validLabeled, validDecorative];
    };

    assert.equal(typeof typeChecks, "function");
  });
});

describe("TitleBar settings update metadata", () => {
  it("maps available, downloading, downloaded, and idle states to distinct variants and accessible labels", () => {
    const idle = getSettingsUpdateMeta(null);
    assert.equal(idle.variant, null);
    assert.equal(idle.ariaLabel, "Open Settings");
    assert.equal(idle.title, "Settings (⌥S / Alt+S)");

    const available = getSettingsUpdateMeta("available");
    assert.equal(available.variant, "updating");
    assert.match(available.ariaLabel, /Update available/);
    assert.match(available.title, /Update available/);

    const downloading = getSettingsUpdateMeta("downloading");
    assert.equal(downloading.variant, "updating");
    assert.match(downloading.ariaLabel, /Downloading update/);
    assert.match(downloading.title, /Downloading update/);

    const downloaded = getSettingsUpdateMeta("downloaded");
    assert.equal(downloaded.variant, "downloaded");
    assert.match(downloaded.ariaLabel, /Update ready to install/);
    assert.match(downloaded.title, /Update ready to install/);

    assert.notEqual(
      STATUS_INDICATOR_GLYPH_NAME[available.variant],
      STATUS_INDICATOR_GLYPH_NAME[downloaded.variant],
    );
  });
});

describe("SettingsPanel update nav status mapping", () => {
  it("maps updater states to semantic StatusIndicator variants and descriptive labels", () => {
    assert.equal(getSettingsUpdateStatus(null), undefined);
    assert.equal(getSettingsUpdateStatus("idle"), undefined);
    assert.deepEqual(getSettingsUpdateStatus("available"), {
      variant: "updating",
      label: "Update available",
    });
    assert.deepEqual(getSettingsUpdateStatus("downloading"), {
      variant: "updating",
      label: "Downloading update",
    });
    assert.deepEqual(getSettingsUpdateStatus("downloaded"), {
      variant: "downloaded",
      label: "Update ready to install",
    });
  });
});

describe("AutoAnswerToggle non-color status indicators", () => {
  it("renders four mutually distinct icon glyphs in compact mode and keeps state text accessible below md", () => {
    const states = [
      { enabled: false, status: "off" as const, expectedText: "Off" },
      { enabled: true, status: "listening" as const, expectedText: "On" },
      { enabled: true, status: "speaking" as const, expectedText: "Hearing" },
      { enabled: true, status: "thinking" as const, expectedText: "Answering" },
    ];

    const shapes = new Set<string>();

    for (const { enabled, status, expectedText } of states) {
      const html = renderToStaticMarkup(
        <AutoAnswerToggle
          enabled={enabled}
          status={status}
          onToggle={() => {}}
          compact
        />,
      );

      assert.match(html, new RegExp(`data-status="${status}"`));
      // StatusIndicator is decorative because the state label span exposes the text to SR.
      assert.match(
        html,
        /<span\b[^>]*data-slot="status-indicator"[^>]*aria-hidden="true"/,
      );
      // Compact state text stays exposed to screen readers below md (sr-only, not display:none).
      assert.match(html, /\bsr-only\b[^>]*\bmd:not-sr-only\b/);
      assert.match(html, new RegExp(`>${expectedText}</span>`));

      shapes.add(extractSvgInnerMarkup(html));
    }

    assert.equal(shapes.size, 4);
  });
});

describe("TranscriptionCard recording status indicator", () => {
  it("renders distinct glyphs and accessible labels for recording vs idle", () => {
    const baseProps = {
      transcriptionBoxRef: { current: null },
      segments: [],
      onClear: () => {},
    };

    const idleHtml = renderToStaticMarkup(
      <TranscriptionCard {...baseProps} isRecording={false} />,
    );
    const recordingHtml = renderToStaticMarkup(
      <TranscriptionCard {...baseProps} isRecording />,
    );

    assert.match(idleHtml, /data-status="off"/);
    assert.match(idleHtml, /<span class="sr-only">Recording idle<\/span>/);

    assert.match(recordingHtml, /data-status="recording"/);
    assert.match(
      recordingHtml,
      /<span class="sr-only">Recording active<\/span>/,
    );
    assert.match(recordingHtml, /\bmotion-safe:animate-recording-pulse\b/);

    assert.notEqual(
      extractSvgInnerMarkup(idleHtml),
      extractSvgInnerMarkup(recordingHtml),
    );
  });
});
