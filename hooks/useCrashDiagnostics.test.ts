import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  BuildGitHubIssueUrlOptions,
  DiagnosticsSnapshot,
} from "@/lib/diagnostics";
import {
  type CrashDiagnosticsDeps,
  useCrashDiagnostics,
} from "./useCrashDiagnostics";

const GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Document",
  "EventTarget",
  "Event",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const SAMPLE_SNAPSHOT: DiagnosticsSnapshot = {
  appVersion: "v0.31.0",
  platform: "macOS (darwin)",
  runtime: "electron",
  aiProvider: "OpenAI",
  aiConfigured: true,
  sttProvider: "Deepgram",
  sttConfigured: true,
  screenAccess: "Granted",
  globalShortcuts: "Active (4/4)",
  errorMessage: "Error: boom",
  collectedAt: "2026-01-01T00:00:00.000Z",
};

interface ScheduledTimer {
  id: number;
  delay: number;
  callback: () => void;
  cleared: boolean;
}

describe("useCrashDiagnostics", () => {
  let domWindow: Window;
  let savedGlobals: Map<string, PropertyDescriptor | undefined>;
  let container: HTMLDivElement;
  let root: Root | null = null;
  let timers: ScheduledTimer[];
  let nextTimerId: number;

  function installFakeTimers() {
    timers = [];
    nextTimerId = 1;

    (domWindow as unknown as Record<string, unknown>).setTimeout = (
      fn: () => void,
      delay?: number,
    ) => {
      const id = nextTimerId++;
      timers.push({
        id,
        delay: delay ?? 0,
        callback: fn,
        cleared: false,
      });
      return id;
    };

    (domWindow as unknown as Record<string, unknown>).clearTimeout = (
      id?: number,
    ) => {
      const entry = timers.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    };
  }

  function flushTimer(id: number) {
    const entry = timers.find((t) => t.id === id);
    assert.ok(entry, `expected timer ${id} to exist`);
    assert.equal(
      entry.cleared,
      false,
      `expected timer ${id} not to be cleared`,
    );
    entry.callback();
  }

  beforeEach(() => {
    savedGlobals = new Map();
    for (const key of GLOBAL_KEYS) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    domWindow = new Window({ url: "http://localhost:3000/" });
    installFakeTimers();

    for (const key of GLOBAL_KEYS) {
      if (key === "IS_REACT_ACT_ENVIRONMENT") {
        Object.defineProperty(globalThis, key, {
          value: true,
          configurable: true,
          writable: true,
        });
        continue;
      }
      const value =
        key === "window"
          ? domWindow
          : (domWindow as unknown as Record<string, unknown>)[key];
      Object.defineProperty(globalThis, key, {
        value,
        configurable: true,
        writable: true,
      });
    }

    const containerEl = domWindow.document.createElement("div");
    domWindow.document.body.appendChild(containerEl);
    container = containerEl as unknown as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    domWindow.close();

    for (const key of GLOBAL_KEYS) {
      const desc = savedGlobals.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
  });

  async function mountHook(error: unknown, deps?: CrashDiagnosticsDeps) {
    let latest: ReturnType<typeof useCrashDiagnostics> | null = null;

    function Harness() {
      latest = useCrashDiagnostics(error, deps);
      return React.createElement("div");
    }

    await act(async () => {
      root?.render(React.createElement(Harness));
    });

    return {
      get current() {
        assert.ok(latest, "expected useCrashDiagnostics to be mounted");
        return latest;
      },
      async unmount() {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      },
    };
  }

  it("copies formatted diagnostics, transitions to copied, and resets to idle after 2000ms", async () => {
    const copiedTexts: string[] = [];
    const err = new Error("boom");

    const harness = await mountHook(err, {
      collectDiagnostics: async (opts) => {
        assert.equal(opts?.error, err);
        return SAMPLE_SNAPSHOT;
      },
      formatDiagnosticsReport: (snapshot) => {
        assert.equal(snapshot, SAMPLE_SNAPSHOT);
        return "App Version: v0.31.0\nError: Error: boom";
      },
      copyToClipboard: async (text) => {
        copiedTexts.push(text);
        return true;
      },
    });

    assert.equal(harness.current.copyState, "idle");

    await act(async () => {
      await harness.current.handleCopyDiagnostics();
    });

    assert.deepEqual(copiedTexts, ["App Version: v0.31.0\nError: Error: boom"]);
    assert.equal(harness.current.copyState, "copied");
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 2000);
    assert.equal(timers[0].cleared, false);

    // Repeating copy clears the prior timer before setting a new one.
    await act(async () => {
      await harness.current.handleCopyDiagnostics();
    });

    assert.equal(timers.length, 2);
    assert.equal(timers[0].cleared, true);
    assert.equal(timers[1].delay, 2000);
    assert.equal(timers[1].cleared, false);
    assert.equal(harness.current.copyState, "copied");

    // Firing the active 2000ms timer resets copyState back to idle.
    await act(async () => {
      flushTimer(timers[1].id);
    });

    assert.equal(harness.current.copyState, "idle");
  });

  it("sets copyState to error when copyToClipboard returns false", async () => {
    let copyResult = true;

    const harness = await mountHook(new Error("clipboard denied"), {
      collectDiagnostics: async () => SAMPLE_SNAPSHOT,
      formatDiagnosticsReport: () => "diagnostics report",
      copyToClipboard: async () => copyResult,
    });

    // First succeed so a 2000ms reset timer is active.
    await act(async () => {
      await harness.current.handleCopyDiagnostics();
    });
    assert.equal(harness.current.copyState, "copied");
    assert.equal(timers.length, 1);
    assert.equal(timers[0].cleared, false);

    // Next attempt returns false: transitions to error and cancels the prior timer.
    copyResult = false;
    await act(async () => {
      await harness.current.handleCopyDiagnostics();
    });

    assert.equal(harness.current.copyState, "error");
    assert.equal(timers[0].cleared, true);
    assert.equal(timers.length, 1);
  });

  it("sets copyState to error when copying throws", async () => {
    const harness = await mountHook(new Error("copy crash"), {
      collectDiagnostics: async () => SAMPLE_SNAPSHOT,
      formatDiagnosticsReport: () => "diagnostics report",
      copyToClipboard: async () => {
        throw new Error("clipboard unavailable");
      },
    });

    await act(async () => {
      await harness.current.handleCopyDiagnostics();
    });

    assert.equal(harness.current.copyState, "error");
    assert.equal(timers.length, 0);
  });

  it("clears the pending 2000ms reset timeout on unmount", async () => {
    const harness = await mountHook(new Error("unmount test"), {
      collectDiagnostics: async () => SAMPLE_SNAPSHOT,
      formatDiagnosticsReport: () => "diagnostics report",
      copyToClipboard: async () => true,
    });

    await act(async () => {
      await harness.current.handleCopyDiagnostics();
    });

    assert.equal(harness.current.copyState, "copied");
    assert.equal(timers.length, 1);
    assert.equal(timers[0].cleared, false);

    await harness.unmount();

    assert.equal(timers[0].cleared, true);
  });

  it("opens a GitHub issue URL with diagnostics, and falls back to diagnostics: null when collectDiagnostics rejects", async () => {
    const issueCalls: BuildGitHubIssueUrlOptions[] = [];
    const openedUrls: string[] = [];
    const nonErrorValue = "string-thrown-from-render";
    let shouldReject = false;

    const harness = await mountHook(nonErrorValue, {
      collectDiagnostics: async (opts) => {
        assert.equal(opts?.error, nonErrorValue);
        if (shouldReject) {
          throw new Error("IPC bridge failed");
        }
        return SAMPLE_SNAPSHOT;
      },
      buildGitHubIssueUrl: (opts = {}) => {
        issueCalls.push(opts);
        return opts.diagnostics
          ? "https://github.com/example/repo/issues/new?with=diagnostics"
          : "https://github.com/example/repo/issues/new?with=fallback";
      },
      openExternalUrl: async (url) => {
        openedUrls.push(url);
      },
    });

    await act(async () => {
      await harness.current.handleReportIssue();
    });

    assert.equal(issueCalls.length, 1);
    assert.equal(issueCalls[0].title, "App crash report");
    assert.equal(issueCalls[0].error, nonErrorValue);
    assert.equal(issueCalls[0].diagnostics, SAMPLE_SNAPSHOT);
    assert.deepEqual(openedUrls, [
      "https://github.com/example/repo/issues/new?with=diagnostics",
    ]);

    shouldReject = true;
    await act(async () => {
      await harness.current.handleReportIssue();
    });

    assert.equal(issueCalls.length, 2);
    assert.equal(issueCalls[1].title, "App crash report");
    assert.equal(issueCalls[1].error, nonErrorValue);
    assert.equal(issueCalls[1].diagnostics, null);
    assert.deepEqual(openedUrls, [
      "https://github.com/example/repo/issues/new?with=diagnostics",
      "https://github.com/example/repo/issues/new?with=fallback",
    ]);
  });

  it("works end-to-end with default diagnostics and browser utilities", async () => {
    const writtenTexts: string[] = [];
    const openedUrls: string[] = [];

    Object.defineProperty(domWindow.navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          writtenTexts.push(text);
        },
      },
      configurable: true,
    });
    (domWindow as unknown as Record<string, unknown>).open = (url: string) => {
      openedUrls.push(url);
      return null;
    };

    const harness = await mountHook(new Error("default wiring failure"));

    await act(async () => {
      await harness.current.handleCopyDiagnostics();
    });

    assert.equal(harness.current.copyState, "copied");
    assert.equal(writtenTexts.length, 1);
    assert.ok(writtenTexts[0].includes("default wiring failure"));

    await act(async () => {
      await harness.current.handleReportIssue();
    });

    assert.equal(openedUrls.length, 1);
    assert.ok(openedUrls[0].includes("/issues/new?"));
    assert.ok(openedUrls[0].includes("App+crash+report"));
  });
});
