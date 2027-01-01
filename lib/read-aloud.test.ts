import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type ReadAloudHandle, useReadAloud } from "@/hooks/useReadAloud";
import {
  DEFAULT_READ_ALOUD_SETTINGS,
  isSpeechSynthesisSupported,
  normalizeReadAloudRate,
  READ_ALOUD_STORAGE_KEY,
  readReadAloudSettings,
  stripMarkdownForSpeech,
  writeReadAloudSettings,
} from "@/lib/read-aloud";

interface MockUtterance {
  text: string;
  rate: number;
  voice: SpeechSynthesisVoice | null;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev?: unknown) => void) | null;
}

function createMockSpeechSynthesis(voices: SpeechSynthesisVoice[] = []) {
  const spoken: MockUtterance[] = [];
  let cancelCount = 0;
  let current: MockUtterance | null = null;
  const listeners = new Map<string, Set<() => void>>();

  const synth = {
    getVoices: () => voices,
    speak: (utterance: MockUtterance) => {
      spoken.push(utterance);
      current = utterance;
      utterance.onstart?.();
    },
    cancel: () => {
      cancelCount += 1;
      const prev = current;
      current = null;
      if (prev) {
        prev.onerror?.({ error: "canceled" });
      }
    },
    addEventListener: (event: string, fn: () => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(fn);
      listeners.set(event, set);
    },
    removeEventListener: (event: string, fn: () => void) => {
      listeners.get(event)?.delete(fn);
    },
    onvoiceschanged: null as (() => void) | null,
  };

  class MockSpeechSynthesisUtterance implements MockUtterance {
    text: string;
    rate = 1;
    voice: SpeechSynthesisVoice | null = null;
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  return {
    synth,
    UtteranceClass: MockSpeechSynthesisUtterance,
    spoken,
    getCancelCount: () => cancelCount,
    emitVoicesChanged: () => {
      for (const fn of listeners.get("voiceschanged") ?? []) {
        fn();
      }
    },
  };
}

function installHappyDom() {
  const win = new Window();
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement,
    HTMLIFrameElement: (globalThis as Record<string, unknown>)
      .HTMLIFrameElement,
    localStorage: globalThis.localStorage,
    SpeechSynthesisUtterance: (globalThis as Record<string, unknown>)
      .SpeechSynthesisUtterance,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>)
      .IS_REACT_ACT_ENVIRONMENT,
  };

  Object.defineProperty(globalThis, "window", {
    value: win,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: win.document,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: win.navigator,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "HTMLElement", {
    value: win.HTMLElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "HTMLIFrameElement", {
    value: win.HTMLIFrameElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: win.localStorage,
    configurable: true,
    writable: true,
  });
  (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;

  return {
    win,
    restore: () => {
      for (const [key, value] of Object.entries(prev)) {
        Object.defineProperty(globalThis, key, {
          value,
          configurable: true,
          writable: true,
        });
      }
      void win.happyDOM.close();
    },
  };
}

describe("stripMarkdownForSpeech", () => {
  it("removes fenced code blocks while keeping prose around them", () => {
    const md = [
      "Use a Redis Lua script:",
      "",
      "```lua",
      "local key = KEYS[1]",
      "return redis.call('GET', key)",
      "```",
      "",
      "This avoids race conditions.",
    ].join("\n");

    assert.equal(
      stripMarkdownForSpeech(md),
      "Use a Redis Lua script: This avoids race conditions.",
    );
  });

  it("strips inline backticks, heading hashes, emphasis markers, and raw URLs while keeping link labels", () => {
    const md = [
      "## 1. Core Algorithm: **Token Bucket**",
      "- Store `tokens` and `last_refill_ts` per *client* key.",
      "- See [Redis Documentation](https://redis.io/docs/latest) or https://example.com/rate-limit and www.example.org/info.",
      "- ~~Deprecated~~ __atomic__ script.",
    ].join("\n");

    const result = stripMarkdownForSpeech(md);
    assert.equal(
      result,
      "1. Core Algorithm: Token Bucket Store tokens and last_refill_ts per client key. See Redis Documentation or and Deprecated atomic script.",
    );
    assert.ok(!result.includes("```"));
    assert.ok(!result.includes("`"));
    assert.ok(!result.includes("##"));
    assert.ok(!result.includes("**"));
    assert.ok(!result.includes("https://"));
    assert.ok(!result.includes("www."));
    assert.ok(result.includes("Redis Documentation"));
  });

  it("returns empty string for empty or code-only markdown", () => {
    assert.equal(stripMarkdownForSpeech(""), "");
    assert.equal(stripMarkdownForSpeech("```ts\nconst x = 1;\n```"), "");
  });
});

describe("read-aloud settings persistence", () => {
  let dom: ReturnType<typeof installHappyDom> | null = null;

  beforeEach(() => {
    dom = installHappyDom();
    window.localStorage.removeItem(READ_ALOUD_STORAGE_KEY);
  });

  afterEach(() => {
    window.localStorage.removeItem(READ_ALOUD_STORAGE_KEY);
    dom?.restore();
    dom = null;
  });

  it("defaults autoReadAloud to false and rate to 1", () => {
    assert.deepEqual(readReadAloudSettings(), DEFAULT_READ_ALOUD_SETTINGS);
    assert.equal(readReadAloudSettings().autoReadAloud, false);
  });

  it("persists and normalizes settings in localStorage", () => {
    writeReadAloudSettings({
      autoReadAloud: true,
      rate: 1.25,
      voiceURI: "Samantha",
    });
    assert.deepEqual(readReadAloudSettings(), {
      autoReadAloud: true,
      rate: 1.25,
      voiceURI: "Samantha",
    });
    assert.equal(normalizeReadAloudRate(5), 2);
    assert.equal(normalizeReadAloudRate(0.1), 0.5);
    assert.equal(normalizeReadAloudRate(Number.NaN), 1);
  });

  it("falls back to defaults on corrupted JSON", () => {
    window.localStorage.setItem(READ_ALOUD_STORAGE_KEY, "{not-valid-json");
    assert.deepEqual(readReadAloudSettings(), DEFAULT_READ_ALOUD_SETTINGS);
  });
});

describe("useReadAloud hook", () => {
  let dom: ReturnType<typeof installHappyDom> | null = null;
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    dom = installHappyDom();
    window.localStorage.removeItem(READ_ALOUD_STORAGE_KEY);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
    dom?.restore();
    dom = null;
  });

  function mountHook(): { getHandle: () => ReadAloudHandle } {
    let latest: ReadAloudHandle | null = null;
    function Harness() {
      latest = useReadAloud();
      return null;
    }
    act(() => {
      root?.render(React.createElement(Harness));
    });
    return {
      getHandle: () => {
        assert.ok(latest, "Expected useReadAloud handle to be mounted");
        return latest;
      },
    };
  }

  it("falls back cleanly when window.speechSynthesis is missing", () => {
    Object.defineProperty(window, "speechSynthesis", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
      value: undefined,
      configurable: true,
      writable: true,
    });

    assert.equal(isSpeechSynthesisSupported(), false);
    const { getHandle } = mountHook();
    assert.equal(getHandle().isSupported, false);
    assert.equal(getHandle().isSpeaking, false);
    assert.equal(getHandle().speak("Hello world"), false);
  });

  it("speaks stripped markdown, handles empty voice lists, and cancels immediately on new speech or unmount", () => {
    const mock = createMockSpeechSynthesis([]);
    Object.defineProperty(window, "speechSynthesis", {
      value: mock.synth,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
      value: mock.UtteranceClass,
      configurable: true,
      writable: true,
    });

    const { getHandle } = mountHook();
    assert.equal(getHandle().isSupported, true);
    assert.equal(getHandle().voices.length, 0);
    assert.equal(getHandle().autoReadAloud, false);

    act(() => {
      getHandle().setRate(1.25);
    });

    act(() => {
      const ok = getHandle().speak(
        "## Answer\nUse `Redis` [docs](https://redis.io)",
      );
      assert.equal(ok, true);
    });

    assert.equal(getHandle().isSpeaking, true);
    assert.equal(mock.spoken.length, 1);
    assert.equal(mock.spoken[0]?.text, "Answer Use Redis docs");
    assert.equal(mock.spoken[0]?.rate, 1.25);

    // Speaking a new answer cancels the previous utterance without clobbering isSpeaking
    act(() => {
      getHandle().speak("Second answer");
    });
    assert.equal(getHandle().isSpeaking, true);
    assert.equal(mock.spoken.length, 2);
    assert.equal(mock.spoken[1]?.text, "Second answer");
    assert.ok(mock.getCancelCount() >= 2);

    // Stop cancels immediately and resets isSpeaking
    const cancelsBeforeStop = mock.getCancelCount();
    act(() => {
      getHandle().stop();
    });
    assert.equal(getHandle().isSpeaking, false);
    assert.equal(mock.getCancelCount(), cancelsBeforeStop + 1);

    // Unmount cancels active speech
    act(() => {
      getHandle().speak("Third answer");
    });
    const cancelsBeforeUnmount = mock.getCancelCount();
    act(() => {
      root?.unmount();
      root = null;
    });
    assert.equal(mock.getCancelCount(), cancelsBeforeUnmount + 1);
  });

  it("selects matching voice by voiceURI when voices are available", () => {
    const voiceA = {
      voiceURI: "com.apple.samantha",
      name: "Samantha",
      lang: "en-US",
      default: false,
      localService: true,
    } as SpeechSynthesisVoice;
    const mock = createMockSpeechSynthesis([voiceA]);
    Object.defineProperty(window, "speechSynthesis", {
      value: mock.synth,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
      value: mock.UtteranceClass,
      configurable: true,
      writable: true,
    });

    const { getHandle } = mountHook();
    assert.equal(getHandle().voices.length, 1);

    act(() => {
      getHandle().setVoiceURI("com.apple.samantha");
    });
    act(() => {
      getHandle().speak("Testing voice selection");
    });

    assert.equal(mock.spoken[0]?.voice?.voiceURI, "com.apple.samantha");
  });
});
