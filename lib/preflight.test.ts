import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ByokStatus } from "@/electron";
import { buildDeepgramProjectsUrl, scrubSecrets } from "@/lib/byok-shared";
import {
  areAllPreflightChecksPassed,
  clearPreflightVerified,
  computeByokFingerprint,
  computeRmsFromTimeDomain,
  getOsAudioGuidance,
  isPreflightVerified,
  levelToSegmentCount,
  PREFLIGHT_SPEECH_THRESHOLD,
  rmsToDbLabel,
  rmsToDisplayLevel,
  savePreflightVerified,
} from "@/lib/preflight";

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

function makeReadyStatus(overrides: Partial<ByokStatus> = {}): ByokStatus {
  return {
    sttProvider: "deepgram",
    deepgram: {
      tokenLast4: "9876",
      baseUrl: "https://api.deepgram.com",
      host: "api.deepgram.com",
      model: "nova-3",
    },
    openai: {
      tokenLast4: "1234",
      baseUrl: "https://api.openai.com/v1",
      host: "api.openai.com",
      modelName: "gpt-4.1-mini",
    },
    llmProviders: [
      {
        id: "default",
        name: "OpenAI",
        tokenLast4: "1234",
        baseUrl: "https://api.openai.com/v1",
        host: "api.openai.com",
        modelName: "gpt-4.1-mini",
      },
    ],
    activeLlmProviderId: "default",
    openaiStt: null,
    encryptionAvailable: true,
    ...overrides,
  };
}

describe("buildDeepgramProjectsUrl", () => {
  it("normalizes https, wss, and /v1/listen paths", () => {
    assert.equal(
      buildDeepgramProjectsUrl("https://api.deepgram.com"),
      "https://api.deepgram.com/v1/projects",
    );
    assert.equal(
      buildDeepgramProjectsUrl("wss://api.deepgram.com/v1/listen"),
      "https://api.deepgram.com/v1/projects",
    );
    assert.equal(
      buildDeepgramProjectsUrl("ws://localhost:7860/proxy/v1"),
      "http://localhost:7860/proxy/v1/projects",
    );
  });
});

describe("preflight verification persistence", () => {
  it("verifies matching config and platform, invalidates on credential or platform change", () => {
    const storage = createMemoryStorage();
    const status = makeReadyStatus();

    assert.equal(isPreflightVerified(status, "win32", storage), false);

    const record = savePreflightVerified(status, "win32", storage);
    assert.notEqual(record, null);
    assert.equal(isPreflightVerified(status, "win32", storage), true);

    // Different platform invalidates verification
    assert.equal(isPreflightVerified(status, "darwin", storage), false);

    // Changed STT key invalidates verification
    const rotated = makeReadyStatus({
      deepgram: {
        tokenLast4: "5555",
        baseUrl: "https://api.deepgram.com",
        host: "api.deepgram.com",
        model: "nova-3",
      },
    });
    assert.notEqual(
      computeByokFingerprint(rotated),
      computeByokFingerprint(status),
    );
    assert.equal(isPreflightVerified(rotated, "win32", storage), false);

    // Clearing removes verification
    clearPreflightVerified(storage);
    assert.equal(isPreflightVerified(status, "win32", storage), false);
  });

  it("returns false when BYOK is incomplete", () => {
    const storage = createMemoryStorage();
    const incomplete = makeReadyStatus({ deepgram: null });
    savePreflightVerified(incomplete, "win32", storage);
    assert.equal(isPreflightVerified(incomplete, "win32", storage), false);
  });

  it("areAllPreflightChecksPassed requires passed status for AI, STT, OS audio, and self-test", () => {
    const base = {
      llmConfigured: true,
      llmCheckState: "passed" as const,
      sttConfigured: true,
      sttCheckState: "passed" as const,
      osAudioReady: true,
      selfTestStatus: "passed" as const,
    };

    assert.equal(areAllPreflightChecksPassed(base), true);

    // Untested, in-flight, or failed AI checks must block verification
    assert.equal(
      areAllPreflightChecksPassed({ ...base, llmCheckState: "idle" }),
      false,
    );
    assert.equal(
      areAllPreflightChecksPassed({ ...base, llmCheckState: "testing" }),
      false,
    );
    assert.equal(
      areAllPreflightChecksPassed({ ...base, llmCheckState: "failed" }),
      false,
    );

    // Untested, in-flight, or failed STT checks must block verification
    assert.equal(
      areAllPreflightChecksPassed({ ...base, sttCheckState: "idle" }),
      false,
    );
    assert.equal(
      areAllPreflightChecksPassed({ ...base, sttCheckState: "testing" }),
      false,
    );
    assert.equal(
      areAllPreflightChecksPassed({ ...base, sttCheckState: "failed" }),
      false,
    );

    // Missing config, OS audio permission, or loopback audio pass must block verification
    assert.equal(
      areAllPreflightChecksPassed({ ...base, llmConfigured: false }),
      false,
    );
    assert.equal(
      areAllPreflightChecksPassed({ ...base, sttConfigured: false }),
      false,
    );
    assert.equal(
      areAllPreflightChecksPassed({ ...base, osAudioReady: false }),
      false,
    );
    assert.equal(
      areAllPreflightChecksPassed({ ...base, selfTestStatus: "idle" }),
      false,
    );
    assert.equal(
      areAllPreflightChecksPassed({ ...base, selfTestStatus: "warning" }),
      false,
    );
  });
});

describe("cross-platform OS audio guidance", () => {
  it("provides Windows WASAPI, macOS Screen Recording, Linux PipeWire/PulseAudio, and Browser guidance", () => {
    const win = getOsAudioGuidance("win32", true);
    assert.ok(win.title.includes("Windows"));
    assert.equal(win.captureMethodLabel, "WASAPI Loopback");
    assert.equal(win.settingsButtonLabel, "Open Sound Settings");

    const mac = getOsAudioGuidance("darwin", true);
    assert.ok(mac.title.includes("macOS"));
    assert.equal(mac.settingsButtonLabel, "Open System Settings");

    const linux = getOsAudioGuidance("linux", true);
    assert.ok(linux.title.includes("Linux"));
    assert.ok(linux.captureMethodLabel.includes("PipeWire"));
    assert.equal(linux.settingsButtonLabel, null);

    // Browser dev mode hides Electron-only OS settings buttons
    const web = getOsAudioGuidance("darwin", false);
    assert.equal(web.platform, "web");
    assert.equal(web.settingsButtonLabel, null);
  });
});

describe("audio RMS and meter helpers", () => {
  it("computes zero level for flat silence and above-threshold level for active signal", () => {
    const silent = new Uint8Array(512).fill(128);
    const silentRms = computeRmsFromTimeDomain(silent);
    assert.equal(silentRms, 0);
    assert.equal(rmsToDisplayLevel(silentRms), 0);
    assert.equal(rmsToDbLabel(silentRms), "0.0 dB");
    assert.equal(levelToSegmentCount(0, 16), 0);

    const active = new Uint8Array(512);
    for (let i = 0; i < active.length; i++) {
      active[i] = i % 2 === 0 ? 156 : 100;
    }
    const activeRms = computeRmsFromTimeDomain(active);
    const display = rmsToDisplayLevel(activeRms);
    assert.ok(display > PREFLIGHT_SPEECH_THRESHOLD);
    assert.ok(levelToSegmentCount(display, 16) > 0);
  });

  it("scrubSecrets redacts raw API keys and auth headers", () => {
    const raw =
      "Failed with Authorization: Token abcdef1234567890123456 and Bearer sk-testsecret123456";
    const scrubbed = scrubSecrets(raw);
    assert.ok(!scrubbed.includes("abcdef1234567890123456"));
    assert.ok(!scrubbed.includes("sk-testsecret123456"));
  });
});
