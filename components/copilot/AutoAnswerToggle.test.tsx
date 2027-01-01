import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AutoAnswerToggle } from "@/components/copilot/AutoAnswerToggle";
import { SttSettingsSection } from "@/components/settings/SttSettingsSection";

describe("AutoAnswerToggle split control", () => {
  it("preserves role=switch ON/OFF toggle and renders preset trigger in Full mode", () => {
    const html = renderToStaticMarkup(
      <AutoAnswerToggle
        enabled
        status="listening"
        onToggle={() => {}}
        pauseTimingPreset="quality"
      />,
    );

    assert.match(html, /role="switch"[^>]*aria-checked="true"/);
    assert.ok(html.includes("Auto-Answer"));
    assert.match(html, /aria-haspopup="listbox"/);
    assert.match(html, /aria-expanded="false"/);
    assert.ok(html.includes("Quality"));
  });

  it("renders compact timing badge instead of full label when compact=true", () => {
    const html = renderToStaticMarkup(
      <AutoAnswerToggle
        compact
        enabled={false}
        status="off"
        onToggle={() => {}}
        pauseTimingPreset="fast"
      />,
    );

    assert.match(html, /role="switch"[^>]*aria-checked="false"/);
    assert.match(html, /aria-haspopup="listbox"/);
    assert.ok(html.includes("0.5s"));
  });
});

describe("SttSettingsSection Pause Timing selector", () => {
  it("renders the shared Pause Timing radiogroup with Fast, Medium, and Quality above provider tabs", () => {
    const html = renderToStaticMarkup(
      <SttSettingsSection
        status={null}
        onStatusChange={() => {}}
        onError={() => {}}
        onInfo={() => {}}
      />,
    );

    const pauseHeadingIdx = html.indexOf("Pause Timing");
    const tabsListIdx = html.indexOf('aria-label="Speech-to-Text provider"');
    assert.ok(pauseHeadingIdx > -1, "Pause Timing section must render");
    assert.ok(tabsListIdx > -1, "STT provider tabs must render");
    assert.ok(
      pauseHeadingIdx < tabsListIdx,
      "Pause Timing selector must appear above the STT provider tabs",
    );
    assert.match(html, /role="radiogroup"[^>]*aria-label="Pause timing"/);
    assert.ok(html.includes("Fast"));
    assert.ok(html.includes("Medium"));
    assert.ok(html.includes("Quality"));
  });
});
