import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Select } from "@/components/ui/select";

const BARE_FOCUS_OUTLINE_NONE_RE = /(^|\s)focus:outline-none(\s|$)/;

function assertFocusVisibleRing(className: string, label: string) {
  assert.ok(
    className.includes("focus-visible:outline-none"),
    `${label} should include focus-visible:outline-none`,
  );
  assert.ok(
    className.includes("focus-visible:ring-2"),
    `${label} should include focus-visible:ring-2`,
  );
  assert.ok(
    className.includes("focus-visible:ring-ring"),
    `${label} should include focus-visible:ring-ring`,
  );
  assert.ok(
    className.includes("focus-visible:ring-offset-1"),
    `${label} should include focus-visible:ring-offset-1`,
  );
  assert.ok(
    className.includes("focus-visible:ring-offset-surface-base"),
    `${label} should include focus-visible:ring-offset-surface-base`,
  );
  assert.ok(
    !className.includes("focus:border-accent/60"),
    `${label} must not use low-contrast focus:border-accent/60`,
  );
  assert.ok(
    !BARE_FOCUS_OUTLINE_NONE_RE.test(className),
    `${label} must not use bare focus:outline-none`,
  );
}

describe("Select UI primitive", () => {
  it("renders a native select with WCAG 2.2 AA focus-visible ring and optional chevron by default", () => {
    const html = renderToStaticMarkup(
      <Select aria-label="Interview stage" defaultValue="onsite">
        <option value="">Stage…</option>
        <option value="onsite">Onsite</option>
      </Select>,
    );

    assert.match(html, /^<div class="relative"><select/);
    assert.ok(html.includes("<svg"), "should render trailing ChevronDown icon");
    assert.ok(
      html.includes('aria-hidden="true"'),
      "chevron icon should be hidden from assistive tech",
    );

    const selectClassMatch = html.match(/<select[^>]*class="([^"]+)"/);
    assert.ok(selectClassMatch?.[1], "select should render a class attribute");
    const selectClasses = selectClassMatch[1];

    assertFocusVisibleRing(selectClasses, "Select");
    assert.ok(selectClasses.includes("focus-visible:border-border-strong"));
    assert.ok(selectClasses.includes("appearance-none"));
    assert.ok(selectClasses.includes("pr-8"));
    assert.ok(selectClasses.includes("aria-invalid:border-destructive"));
  });

  it("renders a bare select without wrapper or chevron when showChevron={false}", () => {
    const html = renderToStaticMarkup(
      <Select
        aria-label="Plain select"
        showChevron={false}
        className="h-8 text-xs"
      >
        <option value="a">A</option>
      </Select>,
    );

    assert.match(html, /^<select/);
    assert.ok(!html.includes("<svg"), "should not render chevron icon");
    const selectClassMatch = html.match(/<select[^>]*class="([^"]+)"/);
    assert.ok(selectClassMatch?.[1]);
    assertFocusVisibleRing(selectClassMatch[1], "Select(showChevron=false)");
    assert.ok(
      !selectClassMatch[1].includes("appearance-none"),
      "bare select should keep native arrow appearance",
    );
    assert.ok(selectClassMatch[1].includes("h-8"));
    assert.ok(selectClassMatch[1].includes("text-xs"));
  });

  it("supports custom className, wrapperClassName, chevronClassName, aria-invalid, and disabled", () => {
    const html = renderToStaticMarkup(
      <Select
        aria-label="Profile selector"
        aria-invalid={true}
        disabled
        wrapperClassName="min-w-0 flex-1"
        chevronClassName="right-1.5"
        className="h-7 pl-2 pr-6 text-xs"
      >
        <option value="p1">Default</option>
      </Select>,
    );

    assert.ok(html.includes('class="relative min-w-0 flex-1"'));
    assert.ok(html.includes('aria-invalid="true"'));
    assert.ok(html.includes("disabled"));
    assert.ok(html.includes("right-1.5"));

    const selectClassMatch = html.match(/<select[^>]*class="([^"]+)"/);
    assert.ok(selectClassMatch?.[1]);
    assertFocusVisibleRing(selectClassMatch[1], "Customized Select");
    assert.ok(selectClassMatch[1].includes("h-7"));
    assert.ok(selectClassMatch[1].includes("pl-2"));
    assert.ok(selectClassMatch[1].includes("pr-6"));
  });
});

describe("ContextCard and RecorderTranscriber focus & contrast tokens", () => {
  let happyWin: Window;
  let container: HTMLElement | null = null;
  let root: Root | null = null;

  const savedGlobals: Record<string, unknown> = {};
  const globalKeys = [
    "window",
    "document",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "Node",
    "Element",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "navigator",
    "location",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;

  let AppBackdropProvider: typeof import("@/components/AppBackdropContext").AppBackdropProvider;
  let ContextCard: typeof import("@/components/copilot/ContextCard").ContextCard;
  let InterviewContextProvider: typeof import("@/components/InterviewContextProvider").InterviewContextProvider;
  let TranscriptionProvider: typeof import("@/components/TranscriptionContext").TranscriptionProvider;
  let RecorderTranscriber: typeof import("@/components/recorder").default;

  const installDomGlobals = () => {
    Object.assign(globalThis, {
      window: happyWin,
      document: happyWin.document,
      HTMLElement: happyWin.HTMLElement,
      HTMLInputElement: happyWin.HTMLInputElement,
      HTMLSelectElement: happyWin.HTMLSelectElement,
      HTMLButtonElement: happyWin.HTMLButtonElement,
      Node: happyWin.Node,
      Element: happyWin.Element,
      Event: happyWin.Event,
      MouseEvent: happyWin.MouseEvent,
      KeyboardEvent: happyWin.KeyboardEvent,
      navigator: happyWin.navigator,
      location: happyWin.location,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
  };

  before(async () => {
    for (const key of globalKeys) {
      savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
    }

    happyWin = new Window({ url: "http://localhost:3000" });
    installDomGlobals();

    ({ AppBackdropProvider } = await import("@/components/AppBackdropContext"));
    ({ ContextCard } = await import("@/components/copilot/ContextCard"));
    ({ InterviewContextProvider } = await import(
      "@/components/InterviewContextProvider"
    ));
    ({ TranscriptionProvider } = await import(
      "@/components/TranscriptionContext"
    ));
    ({ default: RecorderTranscriber } = await import("@/components/recorder"));
  });

  beforeEach(() => {
    installDomGlobals();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
  });

  after(async () => {
    await happyWin.happyDOM.close();
    for (const key of globalKeys) {
      if (savedGlobals[key] === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        (globalThis as Record<string, unknown>)[key] = savedGlobals[key];
      }
    }
  });

  it("renders ContextCard Profile name, Company, and Interview stage with shared Input/Select focus rings", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <InterviewContextProvider>
              <ContextCard
                formRef={{ current: null }}
                activeFlag={null}
                isLoadingGenerate={false}
                autoAnswer={false}
                autoAnswerStatus="off"
                onToggleAutoAnswer={() => {}}
                onSubmit={(e) => e.preventDefault()}
                onStop={() => {}}
              />
            </InterviewContextProvider>
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    const toggleButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        'button[aria-expanded="false"]',
      ),
    ).find((button) =>
      button.getAttribute("title")?.startsWith("Active profile:"),
    );
    assert.ok(toggleButton, "Context toggle button should render");

    await act(async () => {
      toggleButton.click();
    });

    const profileNameInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Profile name"]',
    );
    const companyInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Company"]',
    );
    const stageSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Interview stage"]',
    );

    assert.ok(profileNameInput, "Profile name Input should render");
    assert.ok(companyInput, "Company Input should render");
    assert.ok(stageSelect, "Interview stage Select should render");

    assertFocusVisibleRing(profileNameInput.className, "Profile name Input");
    assertFocusVisibleRing(companyInput.className, "Company Input");
    assertFocusVisibleRing(stageSelect.className, "Interview stage Select");
  });

  it("renders paused System and muted Mic shortcut hints in recorder.tsx with full-opacity text-text-tertiary", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <AppBackdropProvider>
          <TranscriptionProvider>
            <RecorderTranscriber />
          </TranscriptionProvider>
        </AppBackdropProvider>,
      );
    });

    // Toggle System channel off so both System (paused) and Mic (muted by default)
    // render their inactive shortcut hints.
    const systemButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent?.includes("System · Interviewer"));
    assert.ok(systemButton, "System channel toggle button should render");

    await act(async () => {
      systemButton.click();
    });

    const micButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent?.includes("Mic ·"));
    assert.ok(micButton, "Mic channel toggle button should render");

    if (micButton.getAttribute("aria-pressed") === "true") {
      await act(async () => {
        micButton.click();
      });
    }

    assert.equal(systemButton.getAttribute("aria-pressed"), "false");
    assert.equal(micButton.getAttribute("aria-pressed"), "false");

    const systemHint = systemButton.querySelector("span.font-mono");
    const micHint = micButton.querySelector("span.font-mono");

    assert.ok(systemHint, "Paused System shortcut hint span should render");
    assert.ok(micHint, "Muted Mic shortcut hint span should render");

    assert.ok(
      systemHint.className.includes("text-text-tertiary"),
      "Paused System shortcut hint should use text-text-tertiary",
    );
    assert.ok(
      !systemHint.className.includes("text-text-tertiary/70"),
      "Paused System shortcut hint must not use text-text-tertiary/70",
    );

    assert.ok(
      micHint.className.includes("text-text-tertiary"),
      "Muted Mic shortcut hint should use text-text-tertiary",
    );
    assert.ok(
      !micHint.className.includes("text-text-tertiary/70"),
      "Muted Mic shortcut hint must not use text-text-tertiary/70",
    );
  });
});
