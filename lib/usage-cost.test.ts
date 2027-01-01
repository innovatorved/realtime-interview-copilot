import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  densifyTimeseries,
  estimateRowCost,
  estimateTotalCost,
  formatAudioMinutes,
  formatUsdEstimate,
  getDefaultModelRate,
  getProviderBillingLinks,
  getProviderDisplayName,
  getRateKey,
  isLocalHost,
  loadCustomRates,
  resetCustomRates,
  saveCustomRates,
  USAGE_RATES_STORAGE_KEY,
  type UsagePerModelRow,
} from "./usage-cost";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe("usage-cost helpers", () => {
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    const ls = createMemoryStorage();
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: ls },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("defaults local Ollama hosts and Groq free tier to $0.00", () => {
    assert.equal(isLocalHost("localhost:11434"), true);
    assert.equal(isLocalHost("127.0.0.1:11434"), true);
    assert.equal(isLocalHost("api.openai.com"), false);

    const ollamaRate = getDefaultModelRate({
      action: "completion",
      model: "qwen2.5-coder",
      provider: "openai_compatible",
      host: "localhost:11434",
    });
    assert.deepEqual(ollamaRate, {
      inputPerMillionTokens: 0,
      outputPerMillionTokens: 0,
      audioPerMinute: 0,
    });

    const groqRate = getDefaultModelRate({
      action: "completion",
      model: "openai/gpt-oss-120b",
      provider: "openai_compatible",
      host: "api.groq.com",
    });
    assert.equal(groqRate.inputPerMillionTokens, 0);
    assert.equal(groqRate.outputPerMillionTokens, 0);
  });

  it("estimates LLM and STT spend from char counts and audio seconds", () => {
    const llmRow: UsagePerModelRow = {
      model: "gpt-6-luna",
      action: "completion",
      provider: "openai",
      host: "api.openai.com",
      events: 10,
      promptChars: 4_000_000, // 1M tokens -> $1.25
      responseChars: 4_000_000, // 1M tokens -> $5.00
      audioSeconds: 0,
      errors: 0,
    };
    const sttRow: UsagePerModelRow = {
      model: "nova-3",
      action: "stt_session",
      provider: "deepgram",
      host: "api.deepgram.com",
      events: 3,
      promptChars: 0,
      responseChars: 0,
      audioSeconds: 600, // 10 min -> $0.059
      errors: 0,
    };

    assert.equal(estimateRowCost(llmRow, {}), 6.25);
    assert.ok(Math.abs(estimateRowCost(sttRow, {}) - 0.059) < 1e-6);
    assert.ok(Math.abs(estimateTotalCost([llmRow, sttRow], {}) - 6.309) < 1e-6);
  });

  it("persists and resets custom rates in localStorage and recalculates immediately", () => {
    const row: UsagePerModelRow = {
      model: "qwen2.5-coder",
      action: "completion",
      provider: "openai_compatible",
      host: "localhost:11434",
      events: 5,
      promptChars: 4_000_000,
      responseChars: 4_000_000,
      audioSeconds: 0,
      errors: 0,
    };
    assert.equal(estimateRowCost(row, {}), 0);

    const key = getRateKey(row);
    const custom = {
      [key]: {
        inputPerMillionTokens: 2.0,
        outputPerMillionTokens: 4.0,
        audioPerMinute: 0,
      },
    };
    saveCustomRates(custom);

    const reloaded = loadCustomRates();
    assert.deepEqual(reloaded, custom);
    assert.equal(estimateRowCost(row, reloaded), 6.0);

    resetCustomRates();
    assert.equal(localStorage.getItem(USAGE_RATES_STORAGE_KEY), null);
    assert.deepEqual(loadCustomRates(), {});
  });

  it("formats USD estimates, audio minutes, provider display names, and billing links", () => {
    assert.equal(formatUsdEstimate(0), "$0.00");
    assert.equal(formatUsdEstimate(0.003), "<$0.01");
    assert.equal(formatUsdEstimate(4.82), "$4.82");

    assert.equal(formatAudioMinutes(0), "0 min");
    assert.equal(formatAudioMinutes(20), "<1 min");
    assert.equal(formatAudioMinutes(3120), "52 min");

    assert.equal(
      getProviderDisplayName("openai_compatible", "localhost:11434"),
      "Ollama Local",
    );
    assert.equal(
      getProviderDisplayName(
        "openai_compatible",
        "generativelanguage.googleapis.com",
      ),
      "Gemini",
    );
    assert.equal(
      getProviderDisplayName("deepgram", "api.deepgram.com"),
      "Deepgram",
    );

    const links = getProviderBillingLinks(null, [
      {
        model: "gpt-6-luna",
        action: "completion",
        provider: "openai",
        host: "api.openai.com",
        events: 4,
        promptChars: 1000,
        responseChars: 500,
        audioSeconds: 0,
        errors: 0,
      },
      {
        model: "openai/gpt-oss-120b",
        action: "completion",
        provider: "openai_compatible",
        host: "api.groq.com",
        events: 2,
        promptChars: 500,
        responseChars: 200,
        audioSeconds: 0,
        errors: 0,
      },
    ]);
    assert.deepEqual(
      links.map((l) => l.id),
      ["openai", "groq"],
    );
  });

  it("densifies sparse timeseries into evenly spaced buckets", () => {
    const nowMs = Date.parse("2026-04-16T12:00:00Z");
    const sinceIso = new Date(nowMs - 30 * 86_400_000).toISOString();
    const buckets = densifyTimeseries(
      sinceIso,
      86_400,
      "30d",
      [
        {
          bucket: 0,
          events: 5,
          completions: 4,
          promptChars: 1000,
          responseChars: 500,
          durationMs: 2000,
          audioSeconds: 180,
          errors: 0,
        },
        {
          bucket: 15,
          events: 8,
          completions: 7,
          promptChars: 2000,
          responseChars: 1000,
          durationMs: 4000,
          audioSeconds: 300,
          errors: 1,
        },
      ],
      nowMs,
    );
    assert.equal(buckets.length, 30);
    assert.equal(buckets[0].completions, 4);
    assert.equal(buckets[0].audioMinutes, 3);
    assert.equal(buckets[15].completions, 7);
    assert.equal(buckets[15].audioMinutes, 5);
    assert.equal(buckets[1].completions, 0);
  });
});
