import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { buildByokQueryString } from "./deepgramLiveConnection";
import { startOpenAiRealtimeStt } from "./openaiRealtimeStt";
import {
  computeDeepgramGraceHoldMs,
  DEFAULT_PAUSE_TIMING_PRESET,
  getPauseTimingPreset,
  isPauseTimingPresetId,
  loadPauseTimingPreset,
  normalizePauseTimingPreset,
  PAUSE_TIMING_PRESETS,
  PAUSE_TIMING_PRESET_MAP,
  PAUSE_TIMING_STORAGE_KEY,
  type PauseTimingStorageLike,
  savePauseTimingPreset,
} from "./pauseTimingPresets";

function createMemoryStorage(
  initial: Record<string, string> = {},
): PauseTimingStorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readonly protocols: string | string[] | undefined;
  readyState: number = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  closeCount = 0;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string | Uint8Array): void {
    this.sent.push(typeof data === "string" ? data : String(data));
  }

  close(): void {
    this.closeCount++;
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", { code: 1000, reason: "" });
  }

  triggerOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.emit("open", {});
  }

  private emit(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }
}

describe("pauseTimingPresets registry & serialization", () => {
  it("exposes Fast, Medium, and Quality presets with monotonic thresholds and Medium default", () => {
    assert.equal(DEFAULT_PAUSE_TIMING_PRESET, "medium");
    assert.deepEqual(
      PAUSE_TIMING_PRESETS.map((p) => p.id),
      ["fast", "medium", "quality"],
    );

    const { fast, medium, quality } = PAUSE_TIMING_PRESET_MAP;
    assert.ok(fast.silenceHangoverMs < medium.silenceHangoverMs);
    assert.ok(medium.silenceHangoverMs < quality.silenceHangoverMs);
    assert.ok(fast.utteranceDebounceMs < medium.utteranceDebounceMs);
    assert.ok(medium.utteranceDebounceMs < quality.utteranceDebounceMs);
    assert.ok(fast.deepgramEndpointingMs < medium.deepgramEndpointingMs);
    assert.ok(medium.deepgramEndpointingMs < quality.deepgramEndpointingMs);
    assert.ok(fast.deepgramUtteranceEndMs >= 1000);
    assert.ok(fast.deepgramUtteranceEndMs < medium.deepgramUtteranceEndMs);
    assert.ok(medium.deepgramUtteranceEndMs < quality.deepgramUtteranceEndMs);
    assert.ok(fast.openaiSilenceDurationMs < medium.openaiSilenceDurationMs);
    assert.ok(medium.openaiSilenceDurationMs < quality.openaiSilenceDurationMs);
    assert.ok(
      fast.openaiSilenceChunksToCommit < medium.openaiSilenceChunksToCommit,
    );
    assert.ok(
      medium.openaiSilenceChunksToCommit < quality.openaiSilenceChunksToCommit,
    );
  });

  it("serializes and loads valid presets and falls back to medium on invalid storage values", () => {
    const storage = createMemoryStorage();
    assert.equal(loadPauseTimingPreset(storage), "medium");

    savePauseTimingPreset("quality", storage);
    assert.equal(storage.getItem(PAUSE_TIMING_STORAGE_KEY), "quality");
    assert.equal(loadPauseTimingPreset(storage), "quality");

    savePauseTimingPreset("fast", storage);
    assert.equal(loadPauseTimingPreset(storage), "fast");

    // Corrupted / invalid values must fall back safely to Medium.
    for (const invalid of [
      "",
      "ultra",
      "FAST_INVALID",
      "{}",
      "123",
      "null",
      "undefined",
    ]) {
      storage.setItem(PAUSE_TIMING_STORAGE_KEY, invalid);
      assert.equal(loadPauseTimingPreset(storage), "medium");
    }

    // Case-insensitive whitespace-padded valid string normalizes cleanly.
    storage.setItem(PAUSE_TIMING_STORAGE_KEY, "  QUALITY ");
    assert.equal(loadPauseTimingPreset(storage), "quality");

    assert.equal(isPauseTimingPresetId("fast"), true);
    assert.equal(isPauseTimingPresetId("unknown"), false);
    assert.equal(normalizePauseTimingPreset(null), "medium");
    assert.equal(getPauseTimingPreset("invalid").id, "medium");
  });

  it("handles throwing storage implementations gracefully", () => {
    const throwingStorage: PauseTimingStorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    assert.equal(loadPauseTimingPreset(throwingStorage), "medium");
    assert.equal(savePauseTimingPreset("fast", throwingStorage), "fast");
  });

  it("computes Deepgram client-side grace hold only when switching to a more patient preset", () => {
    assert.equal(computeDeepgramGraceHoldMs("medium", "medium"), 0);
    assert.equal(computeDeepgramGraceHoldMs("quality", "fast"), 0);
    assert.equal(computeDeepgramGraceHoldMs(null, "quality"), 0);
    assert.equal(
      computeDeepgramGraceHoldMs("medium", "quality"),
      PAUSE_TIMING_PRESET_MAP.quality.silenceHangoverMs -
        PAUSE_TIMING_PRESET_MAP.medium.silenceHangoverMs,
    );
    assert.equal(
      computeDeepgramGraceHoldMs("fast", "quality"),
      PAUSE_TIMING_PRESET_MAP.quality.silenceHangoverMs -
        PAUSE_TIMING_PRESET_MAP.fast.silenceHangoverMs,
    );
  });
});

describe("buildByokQueryString pause timing parameters", () => {
  it("populates endpointing and utterance_end_ms from the active preset for system audio", () => {
    for (const preset of PAUSE_TIMING_PRESETS) {
      const qs = new URLSearchParams(
        buildByokQueryString({
          baseUrl: "https://api.deepgram.com",
          token: "dg-test",
          model: "nova-3",
          pipeline: "system",
          pauseTimingPreset: preset.id,
        }),
      );
      assert.equal(qs.get("endpointing"), String(preset.deepgramEndpointingMs));
      assert.equal(
        qs.get("utterance_end_ms"),
        String(preset.deepgramUtteranceEndMs),
      );
    }

    // Omitting pauseTimingPreset defaults to medium.
    const defaultQs = new URLSearchParams(
      buildByokQueryString({
        baseUrl: "https://api.deepgram.com",
        token: "dg-test",
        pipeline: "system",
      }),
    );
    assert.equal(
      defaultQs.get("endpointing"),
      String(PAUSE_TIMING_PRESET_MAP.medium.deepgramEndpointingMs),
    );
    assert.equal(
      defaultQs.get("utterance_end_ms"),
      String(PAUSE_TIMING_PRESET_MAP.medium.deepgramUtteranceEndMs),
    );
  });
});

describe("startOpenAiRealtimeStt live pause timing updates", () => {
  let savedWebSocket: unknown;
  let savedWindow: unknown;

  beforeEach(() => {
    savedWebSocket = (globalThis as Record<string, unknown>).WebSocket;
    savedWindow = (globalThis as Record<string, unknown>).window;
    FakeWebSocket.instances = [];
    (globalThis as Record<string, unknown>).WebSocket = FakeWebSocket;
    // Ensure openSttSocket takes the browser WebSocket path (no electronAPI.byokWs).
    (globalThis as Record<string, unknown>).window = {};
  });

  afterEach(() => {
    if (savedWebSocket === undefined) {
      delete (globalThis as Record<string, unknown>).WebSocket;
    } else {
      (globalThis as Record<string, unknown>).WebSocket = savedWebSocket;
    }
    if (savedWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = savedWindow;
    }
  });

  it("sends initial server_vad silence_duration_ms and updates live via session.update without closing the socket", () => {
    const handle = startOpenAiRealtimeStt({
      token: "sk-test",
      model: "gpt-4o-transcribe",
      pauseTimingPreset: "fast",
      onInterim: () => {},
      onFinal: () => {},
      onError: () => {},
      onClose: () => {},
    });

    assert.equal(FakeWebSocket.instances.length, 1);
    const ws = FakeWebSocket.instances[0];
    ws.triggerOpen();

    assert.equal(ws.sent.length, 1);
    const initialMsg = JSON.parse(ws.sent[0]) as {
      type: string;
      session: {
        audio: { input: { turn_detection: { silence_duration_ms: number } } };
      };
    };
    assert.equal(initialMsg.type, "session.update");
    assert.equal(
      initialMsg.session.audio.input.turn_detection.silence_duration_ms,
      PAUSE_TIMING_PRESET_MAP.fast.openaiSilenceDurationMs,
    );

    // Live mid-session preset switch sends a fresh session.update without closing.
    handle.updatePauseTimingPreset("quality");
    assert.equal(ws.closeCount, 0);
    assert.equal(ws.sent.length, 2);
    const updatedMsg = JSON.parse(ws.sent[1]) as {
      type: string;
      session: {
        audio: { input: { turn_detection: { silence_duration_ms: number } } };
      };
    };
    assert.equal(updatedMsg.type, "session.update");
    assert.equal(
      updatedMsg.session.audio.input.turn_detection.silence_duration_ms,
      PAUSE_TIMING_PRESET_MAP.quality.openaiSilenceDurationMs,
    );

    // Re-selecting the same preset is a no-op.
    handle.updatePauseTimingPreset("quality");
    assert.equal(ws.sent.length, 2);

    handle.close();
  });

  it("updates gpt-live-transcribe SILENCE_CHUNKS_TO_COMMIT in memory without reconnecting or sending extra session.update", () => {
    const handle = startOpenAiRealtimeStt({
      token: "sk-test",
      model: "gpt-live-transcribe",
      pauseTimingPreset: "fast",
      autoCommitOnSilence: true,
      onInterim: () => {},
      onFinal: () => {},
      onError: () => {},
      onClose: () => {},
    });

    const ws = FakeWebSocket.instances[0];
    ws.triggerOpen();
    assert.equal(ws.sent.length, 1); // initial session.update

    const countCommits = () =>
      ws.sent.filter((raw) => {
        const parsed = JSON.parse(raw) as { type?: string };
        return parsed.type === "input_audio_buffer.commit";
      }).length;

    // On Fast (2 silence chunks): 1 speech chunk + 2 silent chunks => 1 commit.
    handle.appendAudio("AAAA", 0.05);
    handle.appendAudio("AAAA", 0.001);
    assert.equal(countCommits(), 0);
    handle.appendAudio("AAAA", 0.001);
    assert.equal(countCommits(), 1);

    // Switch live to Quality (8 silence chunks): no extra session.update, socket stays open.
    const sessionUpdatesBefore = ws.sent.filter((raw) => {
      const parsed = JSON.parse(raw) as { type?: string };
      return parsed.type === "session.update";
    }).length;
    handle.updatePauseTimingPreset("quality");
    assert.equal(ws.closeCount, 0);
    const sessionUpdatesAfter = ws.sent.filter((raw) => {
      const parsed = JSON.parse(raw) as { type?: string };
      return parsed.type === "session.update";
    }).length;
    assert.equal(sessionUpdatesAfter, sessionUpdatesBefore);

    // Now requires 8 silent chunks before committing.
    handle.appendAudio("AAAA", 0.05);
    for (let i = 0; i < 7; i++) {
      handle.appendAudio("AAAA", 0.001);
    }
    assert.equal(countCommits(), 1);
    handle.appendAudio("AAAA", 0.001);
    assert.equal(countCommits(), 2);

    handle.close();
  });
});
