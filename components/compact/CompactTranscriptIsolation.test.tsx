import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import React, { act, Profiler, useCallback, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppBackdropProvider } from "@/components/AppBackdropContext";
import { CompactLiveTranscript } from "@/components/compact/CompactLiveTranscript";
import { CompactToolbar } from "@/components/compact/CompactToolbar";
import { OutputPanel } from "@/components/compact/OutputPanel";
import { CopilotSessionProvider } from "@/components/CopilotSessionProvider";
import {
  TranscriptionProvider,
  useHasTranscript,
  useTranscriptionActions,
  useTranscriptionSession,
} from "@/components/TranscriptionContext";
import type { useAskMic } from "@/hooks/useAskMic";
import { useAutoAnswer, useCopilotSubmit } from "@/hooks/useCopilotSubmit";
import type { useMicPushToTalk } from "@/hooks/useMicPushToTalk";
import { FLAGS, type TranscriptionSegment } from "@/lib/types";

const GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLIFrameElement",
  "Element",
  "Node",
  "Document",
  "EventTarget",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "CustomEvent",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

function makeSegments(count: number): TranscriptionSegment[] {
  const result: TranscriptionSegment[] = [];
  for (let i = 0; i < count; i++) {
    result.push({
      id: `seg-${i}`,
      text: `Interviewer segment ${i} about distributed consensus.`,
      words: [],
      startTime: i * 2,
      endTime: i * 2 + 1.5,
      isFinal: true,
      speaker: i % 2,
      timestamp: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
    });
  }
  return result;
}

const STUB_ASK_MIC = {
  state: "idle",
  level: 0,
  error: null,
  isActive: false,
  start: async () => {},
  stop: () => {},
  cancel: () => {},
} as unknown as ReturnType<typeof useAskMic>;

const STUB_PTT = {
  isTapLocked: false,
  pointerHandlers: {},
  keyboardHandlers: {},
  cancel: () => {},
} as unknown as ReturnType<typeof useMicPushToTalk>;

const EMPTY_IMAGES: string[] = [];
const EMPTY_CHAT_MESSAGES: never[] = [];
const NOOP = () => {};

function instrumentMemoComponent<P extends object>(
  memoComp: unknown,
  onRender: () => void,
  name: string,
): React.MemoExoticComponent<(props: P) => React.ReactNode> {
  const m = memoComp as {
    $$typeof?: symbol;
    type?: (props: P) => React.ReactNode;
    compare?: ((prev: Readonly<P>, next: Readonly<P>) => boolean) | null;
  };
  assert.equal(
    m.$$typeof,
    Symbol.for("react.memo"),
    `${name} must be wrapped in React.memo`,
  );
  const inner = m.type;
  assert.equal(typeof inner, "function", `${name} must have a function type`);
  function Instrumented(props: P) {
    onRender();
    return (inner as (props: P) => React.ReactNode)(props);
  }
  Instrumented.displayName = `Instrumented(${name})`;
  return React.memo(Instrumented, m.compare ?? undefined);
}

describe("Compact transcript subscription isolation and ticker DOM cap", () => {
  let happyWin: Window;
  let container: HTMLElement;
  let root: Root | null = null;
  let savedDescriptors: Partial<
    Record<(typeof GLOBAL_KEYS)[number], PropertyDescriptor | undefined>
  > = {};

  beforeEach(() => {
    savedDescriptors = {};
    for (const key of GLOBAL_KEYS) {
      savedDescriptors[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    }

    happyWin = new Window({ url: "http://localhost:3000" });
    const g = globalThis as Record<string, unknown>;
    g.window = happyWin;
    g.document = happyWin.document;
    g.navigator = happyWin.navigator;
    g.HTMLElement = happyWin.HTMLElement;
    g.HTMLIFrameElement = happyWin.HTMLIFrameElement;
    g.Element = happyWin.Element;
    g.Node = happyWin.Node;
    g.Document = happyWin.Document;
    g.EventTarget = happyWin.EventTarget;
    g.Event = happyWin.Event;
    g.KeyboardEvent = happyWin.KeyboardEvent;
    g.MouseEvent = happyWin.MouseEvent;
    g.PointerEvent = happyWin.PointerEvent;
    g.CustomEvent = happyWin.CustomEvent;
    g.localStorage = happyWin.localStorage;
    g.sessionStorage = happyWin.sessionStorage;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    const div = happyWin.document.createElement("div");
    happyWin.document.body.appendChild(div);
    container = div as unknown as HTMLElement;
    root = createRoot(container);
  });

  afterEach(async () => {
    try {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      await happyWin.happyDOM.close();
    } finally {
      for (const key of GLOBAL_KEYS) {
        const desc = savedDescriptors[key];
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete (globalThis as Record<string, unknown>)[key];
        }
      }
    }
  });

  it("removes useTranscriptionData() calls from CopilotSessionProvider, CompactCopilot, and useCopilotSubmit", () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
    const files = [
      "components/CopilotSessionProvider.tsx",
      "components/CompactCopilot.tsx",
      "hooks/useCopilotSubmit.ts",
    ];
    for (const rel of files) {
      const src = readFileSync(resolve(repoRoot, rel), "utf8");
      assert.doesNotMatch(
        src,
        /\buseTranscriptionData\b/,
        `${rel} must not reference useTranscriptionData()`,
      );
    }
  });

  it("keeps CopilotSessionProvider, OutputPanel, CompactCopilot harness, and CompactToolbar at zero re-renders across 100 interim updates over 300 segments", async () => {
    const renders = {
      CopilotSessionProviderCommits: 0,
      CompactCopilotHarness: 0,
      CompactToolbar: 0,
      OutputPanel: 0,
      OutputPanelCommits: 0,
      CompactLiveTranscript: 0,
    };

    const InstrumentedToolbar = instrumentMemoComponent<
      Parameters<typeof CompactToolbar>[0]
    >(
      CompactToolbar,
      () => {
        renders.CompactToolbar += 1;
      },
      "CompactToolbar",
    );
    const InstrumentedOutputPanel = instrumentMemoComponent<
      Parameters<typeof OutputPanel>[0]
    >(
      OutputPanel,
      () => {
        renders.OutputPanel += 1;
      },
      "OutputPanel",
    );

    let actionsRef: ReturnType<typeof useTranscriptionActions> | null = null;
    const setActionsRef = (a: ReturnType<typeof useTranscriptionActions>) => {
      actionsRef = a;
    };
    const bumpHarness = () => {
      renders.CompactCopilotHarness += 1;
    };

    function ActionsCapture() {
      const actions = useTranscriptionActions();
      useEffect(() => {
        setActionsRef(actions);
      }, [actions]);
      return null;
    }

    function CompactCopilotHarness() {
      useEffect(() => {
        bumpHarness();
      });
      const hasTranscript = useHasTranscript();
      const { sessionState } = useTranscriptionSession();
      const { getTranscribedText } = useTranscriptionActions();

      const submit = useCopilotSubmit({
        flag: FLAGS.COPILOT,
        bg: "",
        getTranscribedText,
        surface: "compact",
      });

      useAutoAnswer({
        enabled: true,
        isBusy: submit.isLoading,
        onTrigger: NOOP,
      });

      const handleToggleCollapsed = useCallback(() => {}, []);

      return React.createElement(
        "div",
        { "data-session-state": sessionState },
        React.createElement(InstrumentedToolbar, {
          askMic: STUB_ASK_MIC,
          ptt: STUB_PTT,
          isLoading: submit.isLoading,
          activeFlag: submit.activeFlag,
          hasTranscript,
          attachedImages: EMPTY_IMAGES,
          maxImages: 3,
          isElectron: true,
          isCapturing: false,
          askMode: false,
          showContext: false,
          hasOutput: true,
          outputCollapsed: false,
          showTranscriptPreview: false,
          canSave: false,
          autoAnswer: false,
          autoAnswerStatus: "off",
          onToggleAutoAnswer: NOOP,
          onGenerate: NOOP,
          onStop: NOOP,
          onCaptureScreen: NOOP,
          onToggleAskMode: NOOP,
          onToggleContext: NOOP,
          onToggleOutputCollapsed: NOOP,
          onSave: NOOP,
          onClearTranscription: NOOP,
          onClearAll: NOOP,
        }),
        hasTranscript
          ? React.createElement(
              Profiler,
              {
                id: "CompactLiveTranscript",
                onRender: () => {
                  renders.CompactLiveTranscript += 1;
                },
              },
              React.createElement(CompactLiveTranscript, {
                mode: "ticker",
                collapsed: false,
                onToggleCollapsed: handleToggleCollapsed,
              }),
            )
          : null,
        React.createElement(
          Profiler,
          {
            id: "OutputPanel",
            onRender: () => {
              renders.OutputPanelCommits += 1;
            },
          },
          React.createElement(InstrumentedOutputPanel, {
            outputMode: "transcript",
            chatMessages: EMPTY_CHAT_MESSAGES,
            chatError: null,
            chatIsStreaming: false,
            error: null,
            activeFlag: null,
            isLoading: false,
            focusedQuestion: "How does Raft elect a leader?",
            onDismissError: NOOP,
          }),
        ),
      );
    }

    await act(async () => {
      root?.render(
        React.createElement(
          AppBackdropProvider,
          null,
          React.createElement(
            TranscriptionProvider,
            null,
            React.createElement(ActionsCapture),
            React.createElement(
              Profiler,
              {
                id: "CopilotSessionProvider",
                onRender: () => {
                  renders.CopilotSessionProviderCommits += 1;
                },
              },
              React.createElement(
                CopilotSessionProvider,
                null,
                React.createElement(CompactCopilotHarness),
              ),
            ),
          ),
        ),
      );
    });

    assert.ok(actionsRef, "TranscriptionActionsContext should be mounted");
    const actions = actionsRef as ReturnType<typeof useTranscriptionActions>;

    // Seed 300 existing segments and verify getAnswerCursorIndex reads the ref.
    const baseSegments = makeSegments(300);
    await act(async () => {
      actions.restoreSegments(baseSegments, { answerCursorIndex: 250 });
    });
    assert.equal(actions.getAnswerCursorIndex(), 250);

    // Snapshot render counts after initial seed.
    const before = { ...renders };

    // Stream 100 interim updates on the trailing segment while 300 segments exist.
    for (let i = 1; i <= 100; i++) {
      const updated = baseSegments.slice();
      updated[299] = {
        ...baseSegments[299],
        text: `Live interim question token ${i}`,
        isFinal: false,
      };
      await act(async () => {
        actions.restoreSegments(updated, { answerCursorIndex: 250 });
      });
    }

    assert.equal(
      renders.CopilotSessionProviderCommits -
        before.CopilotSessionProviderCommits,
      0,
      "CopilotSessionProvider must record zero re-renders during interim STT updates",
    );
    assert.equal(
      renders.CompactCopilotHarness - before.CompactCopilotHarness,
      0,
      "CompactCopilot harness (useCopilotSubmit + useAutoAnswer + useHasTranscript) must record zero re-renders during interim STT updates",
    );
    assert.equal(
      renders.CompactToolbar - before.CompactToolbar,
      0,
      "CompactToolbar must record zero re-renders during interim STT updates",
    );
    assert.equal(
      renders.OutputPanel - before.OutputPanel,
      0,
      "OutputPanel must record zero re-renders during interim STT updates",
    );
    assert.equal(
      renders.OutputPanelCommits - before.OutputPanelCommits,
      0,
      "OutputPanel Profiler subtree must record zero commits during interim STT updates",
    );
    assert.equal(
      renders.CompactLiveTranscript - before.CompactLiveTranscript,
      100,
      "CompactLiveTranscript must still receive all 100 interim updates live without throttling",
    );

    const logEl = container.querySelector('[role="log"]');
    assert.ok(logEl, "Ticker log container should be mounted");
    assert.equal(
      logEl.children.length,
      10,
      "Ticker mode must cap DOM rows at 10 even with 300 segments",
    );
    assert.ok(
      logEl.textContent?.includes("Live interim question token 100"),
      "Ticker must display the latest interim token",
    );
  });

  it("caps ticker mode at 10 DOM rows, renders up to 300 memoized rows in list mode, and batches auto-scroll via requestAnimationFrame", async () => {
    let nextFrameId = 1;
    const pendingFrames = new Map<number, FrameRequestCallback>();
    const canceledFrameIds: number[] = [];

    (globalThis as Record<string, unknown>).requestAnimationFrame = (
      cb: FrameRequestCallback,
    ) => {
      const id = nextFrameId++;
      pendingFrames.set(id, cb);
      return id;
    };
    (globalThis as Record<string, unknown>).cancelAnimationFrame = (
      id: number,
    ) => {
      canceledFrameIds.push(id);
      pendingFrames.delete(id);
    };

    const segments = makeSegments(300);

    // 1. Ticker mode with 300 segments -> at most 10 DOM rows (latest 10).
    await act(async () => {
      root?.render(
        React.createElement(CompactLiveTranscript, {
          segments,
          mode: "ticker",
          collapsed: false,
          onToggleCollapsed: NOOP,
        }),
      );
    });

    const tickerLog = container.querySelector(
      '[role="log"]',
    ) as HTMLElement | null;
    assert.ok(tickerLog, "Ticker [role='log'] should render");
    assert.equal(
      tickerLog.children.length,
      10,
      "Ticker mode must mount exactly 10 rows for 300 segments",
    );
    assert.ok(
      tickerLog.textContent?.includes("Interviewer segment 290"),
      "Ticker window should start at segment 290",
    );
    assert.ok(
      tickerLog.textContent?.includes("Interviewer segment 299"),
      "Ticker window should include segment 299",
    );
    assert.ok(
      !tickerLog.textContent?.includes("Interviewer segment 289"),
      "Ticker window must exclude older segments before the last 10",
    );

    // Verify rAF scheduling & cancellation across rapid updates in the same frame.
    let scrollWrites = 0;
    let currentScrollTop = 0;
    Object.defineProperty(tickerLog, "scrollHeight", {
      configurable: true,
      get: () => 480,
    });
    Object.defineProperty(tickerLog, "scrollTop", {
      configurable: true,
      get: () => currentScrollTop,
      set: (val: number) => {
        scrollWrites += 1;
        currentScrollTop = val;
      },
    });

    // Trigger 4 rapid interim updates before flushing animation frames.
    for (let i = 1; i <= 4; i++) {
      const nextSegs = segments.slice();
      nextSegs[299] = {
        ...segments[299],
        text: `Rapid interim update ${i}`,
        isFinal: false,
      };
      await act(async () => {
        root?.render(
          React.createElement(CompactLiveTranscript, {
            segments: nextSegs,
            mode: "ticker",
            collapsed: false,
            onToggleCollapsed: NOOP,
          }),
        );
      });
    }

    assert.equal(
      scrollWrites,
      0,
      "Auto-scroll must not force synchronous layout before requestAnimationFrame fires",
    );
    assert.equal(
      pendingFrames.size,
      1,
      "Superseded animation frames must be canceled so at most one scroll runs per frame",
    );
    assert.ok(
      canceledFrameIds.length >= 4,
      "Each rapid update must cancel the previous pending animation frame",
    );

    // Flush the single remaining frame.
    for (const cb of Array.from(pendingFrames.values())) {
      cb(16);
    }
    pendingFrames.clear();
    assert.equal(scrollWrites, 1, "Flushing rAF should write scrollTop once");
    assert.equal(currentScrollTop, 480);

    // 2. List mode with 300 segments -> renders all 300 rows.
    await act(async () => {
      root?.render(
        React.createElement(CompactLiveTranscript, {
          segments,
          mode: "list",
          collapsed: false,
          onToggleCollapsed: NOOP,
        }),
      );
    });

    const listLog = container.querySelector('[role="log"]');
    assert.ok(listLog, "List [role='log'] should render");
    assert.equal(
      listLog.children.length,
      300,
      "List mode must render up to 300 segments",
    );

    // Unmount cancels any pending animation frame.
    assert.equal(pendingFrames.size, 1);
    const pendingBeforeUnmount = Array.from(pendingFrames.keys())[0];
    await act(async () => {
      root?.unmount();
      root = null;
    });
    assert.ok(
      canceledFrameIds.includes(pendingBeforeUnmount),
      "Unmounting must cancel pending animation frames",
    );
  });

  it("updates CompactToolbar buttons on empty <-> non-empty transcript transitions and isolates collapsed preview updates", async () => {
    let toolbarRenders = 0;
    const InstrumentedToolbar = instrumentMemoComponent<
      Parameters<typeof CompactToolbar>[0]
    >(
      CompactToolbar,
      () => {
        toolbarRenders += 1;
      },
      "CompactToolbar",
    );
    let actionsRef: ReturnType<typeof useTranscriptionActions> | null = null;
    const setActionsRef = (a: ReturnType<typeof useTranscriptionActions>) => {
      actionsRef = a;
    };

    function ActionsCapture() {
      const actions = useTranscriptionActions();
      useEffect(() => {
        setActionsRef(actions);
      }, [actions]);
      return null;
    }

    function ToolbarHost() {
      const hasTranscript = useHasTranscript();
      return React.createElement(InstrumentedToolbar, {
        askMic: STUB_ASK_MIC,
        ptt: STUB_PTT,
        isLoading: false,
        activeFlag: null,
        hasTranscript,
        attachedImages: EMPTY_IMAGES,
        maxImages: 3,
        isElectron: true,
        isCapturing: false,
        askMode: false,
        showContext: false,
        hasOutput: false,
        outputCollapsed: false,
        showTranscriptPreview: true,
        onExpandTranscript: NOOP,
        canSave: false,
        autoAnswer: false,
        autoAnswerStatus: "off",
        onToggleAutoAnswer: NOOP,
        onGenerate: NOOP,
        onStop: NOOP,
        onCaptureScreen: NOOP,
        onToggleAskMode: NOOP,
        onToggleContext: NOOP,
        onToggleOutputCollapsed: NOOP,
        onSave: NOOP,
        onClearTranscription: NOOP,
        onClearAll: NOOP,
      });
    }

    await act(async () => {
      root?.render(
        React.createElement(
          AppBackdropProvider,
          null,
          React.createElement(
            TranscriptionProvider,
            null,
            React.createElement(ActionsCapture),
            React.createElement(ToolbarHost),
          ),
        ),
      );
    });

    const actions = actionsRef as unknown as ReturnType<
      typeof useTranscriptionActions
    >;

    // Empty state: Answer & Summary disabled, Clear transcription absent.
    const answerBtnEmpty = container.querySelector(
      'button[aria-label="Answer"]',
    ) as HTMLButtonElement | null;
    const summaryBtnEmpty = container.querySelector(
      'button[aria-label="Summary"]',
    ) as HTMLButtonElement | null;
    assert.ok(answerBtnEmpty?.disabled, "Answer must be disabled when empty");
    assert.ok(summaryBtnEmpty?.disabled, "Summary must be disabled when empty");
    assert.equal(
      container.querySelector('button[aria-label="Clear transcription"]'),
      null,
      "Clear transcription must be hidden when empty",
    );

    // Transition empty -> non-empty.
    await act(async () => {
      actions.restoreSegments([
        {
          id: "seg-1",
          text: "Explain eventual consistency",
          words: [],
          startTime: 0,
          endTime: 1,
          isFinal: false,
          speaker: 0,
          timestamp: "2026-01-01T00:00:00.000Z",
        },
      ]);
    });

    const answerBtnActive = container.querySelector(
      'button[aria-label="Answer"]',
    ) as HTMLButtonElement | null;
    const summaryBtnActive = container.querySelector(
      'button[aria-label="Summary"]',
    ) as HTMLButtonElement | null;
    assert.equal(
      answerBtnActive?.disabled,
      false,
      "Answer must enable when transcript becomes non-empty",
    );
    assert.equal(
      summaryBtnActive?.disabled,
      false,
      "Summary must enable when transcript becomes non-empty",
    );
    assert.ok(
      container.querySelector('button[aria-label="Clear transcription"]'),
      "Clear transcription must appear when transcript becomes non-empty",
    );
    assert.ok(
      container
        .querySelector('button[aria-label="Expand live transcript"]')
        ?.textContent?.includes("Explain eventual consistency"),
      "Collapsed toolbar preview should display live transcript text",
    );

    // Subsequent interim updates must update the preview WITHOUT re-rendering CompactToolbar.
    const rendersAfterNonEmpty = toolbarRenders;
    for (let i = 1; i <= 10; i++) {
      await act(async () => {
        actions.restoreSegments([
          {
            id: "seg-1",
            text: `Explain eventual consistency token ${i}`,
            words: [],
            startTime: 0,
            endTime: 1 + i * 0.1,
            isFinal: false,
            speaker: 0,
            timestamp: "2026-01-01T00:00:00.000Z",
          },
        ]);
      });
    }
    assert.equal(
      toolbarRenders - rendersAfterNonEmpty,
      0,
      "CompactToolbar must not re-render when only CompactToolbarTranscriptPreview updates",
    );
    assert.ok(
      container
        .querySelector('button[aria-label="Expand live transcript"]')
        ?.textContent?.includes("token 10"),
      "CompactToolbarTranscriptPreview must reflect the latest interim token",
    );

    // Transition non-empty -> empty.
    await act(async () => {
      actions.clearTranscription();
    });

    const answerBtnCleared = container.querySelector(
      'button[aria-label="Answer"]',
    ) as HTMLButtonElement | null;
    const summaryBtnCleared = container.querySelector(
      'button[aria-label="Summary"]',
    ) as HTMLButtonElement | null;
    assert.ok(
      answerBtnCleared?.disabled,
      "Answer must disable again after clearing transcript",
    );
    assert.ok(
      summaryBtnCleared?.disabled,
      "Summary must disable again after clearing transcript",
    );
    assert.equal(
      container.querySelector('button[aria-label="Clear transcription"]'),
      null,
      "Clear transcription must hide again after clearing transcript",
    );
  });
});
