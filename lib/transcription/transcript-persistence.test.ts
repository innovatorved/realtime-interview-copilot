import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { groupIntoSpeakerTurns } from "@/lib/memory/question-detector";
import type { TranscriptionSegment, TranscriptionWord } from "@/lib/types";
import {
  clearPersistedSegments,
  createDeferredPersistScheduler,
  formatTranscriptMarkdown,
  loadPersistedSegments,
  loadPersistedSegmentsAsync,
  persistSegments,
  setIdbAdapterForTesting,
} from "./transcript-persistence";

const STORAGE_KEY = "ric.transcript.v1";
const IDB_STORAGE_KEY = "ric.transcript.idb.v1";
const MAX_PERSISTED_BYTES = 1024 * 1024;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let idbStore = new Map<string, unknown>();
let idbSetImpl: (key: string, value: unknown) => Promise<void> = async (
  key,
  value,
) => {
  idbStore.set(key, value);
};
let idbGetImpl: (key: string) => Promise<unknown> = async (key) =>
  idbStore.get(key);
let idbDelImpl: (key: string) => Promise<void> = async (key) => {
  idbStore.delete(key);
};

let localStorageMap = new Map<string, string>();
let localStorageThrowOnSet = false;

const mockLocalStorage = {
  getItem: (key: string) => localStorageMap.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (localStorageThrowOnSet) {
      throw new Error("QuotaExceededError");
    }
    localStorageMap.set(key, value);
  },
  removeItem: (key: string) => {
    localStorageMap.delete(key);
  },
};

function installMockWindow(extras: Record<string, unknown> = {}): void {
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    localStorage: mockLocalStorage,
    ...extras,
  };
}

const SAMPLE_WORDS = [
  "distributed",
  "systems",
  "architecture",
  "requires",
  "careful",
  "consensus",
  "partitioning",
  "replication",
  "throughput",
  "observability",
  "latency",
  "failover",
  "idempotency",
  "consistency",
  "resilience",
];

function makeWordHeavySegments(
  count: number,
  wordsPerSegment = 15,
): TranscriptionSegment[] {
  const segs: TranscriptionSegment[] = [];
  for (let i = 0; i < count; i++) {
    const speaker = i % 2;
    const baseTime = i * 4.5;
    const words: TranscriptionWord[] = [];
    const tokens: string[] = [];
    for (let w = 0; w < wordsPerSegment; w++) {
      const word = SAMPLE_WORDS[(i + w) % SAMPLE_WORDS.length];
      const punctuated = w === wordsPerSegment - 1 ? `${word}.` : word;
      tokens.push(punctuated);
      words.push({
        word,
        punctuated_word: punctuated,
        start: Number((baseTime + w * 0.25).toFixed(3)),
        end: Number((baseTime + (w + 1) * 0.25).toFixed(3)),
        confidence: 0.987654,
        speaker,
      });
    }
    segs.push({
      id: `segment-${i}`,
      text: tokens.join(" "),
      words,
      startTime: baseTime,
      endTime: baseTime + wordsPerSegment * 0.25,
      confidence: 0.987654,
      speaker,
      isFinal: true,
      timestamp: new Date(1766700000000 + i * 4500).toISOString(),
    });
  }
  return segs;
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

let origWindowDescriptor: PropertyDescriptor | undefined;

function registerPersistenceHooks(): void {
  beforeEach(() => {
    origWindowDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "window",
    );
    localStorageMap = new Map();
    localStorageThrowOnSet = false;
    idbStore = new Map();
    idbSetImpl = async (key, value) => {
      idbStore.set(key, value);
    };
    idbGetImpl = async (key) => idbStore.get(key);
    idbDelImpl = async (key) => {
      idbStore.delete(key);
    };
    setIdbAdapterForTesting({
      get: async <T>(key: IDBValidKey) => (await idbGetImpl(String(key))) as T,
      set: (key: IDBValidKey, value: unknown) => idbSetImpl(String(key), value),
      del: (key: IDBValidKey) => idbDelImpl(String(key)),
    });
    installMockWindow();
  });

  afterEach(async () => {
    await flushMicrotasks();
    setIdbAdapterForTesting(null);
    if (origWindowDescriptor) {
      Object.defineProperty(globalThis, "window", origWindowDescriptor);
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  });
}

describe("transcript-persistence word stripping and payload compaction", () => {
  registerPersistenceHooks();
  it("strips words arrays in persisted localStorage and IDB copies without mutating in-memory segments", async () => {
    const multiSpeakerSeg: TranscriptionSegment = {
      id: "seg-multi",
      text: "Can you explain sharding? Sure, we partition by tenant ID.",
      words: [
        { word: "Can", punctuated_word: "Can", start: 0, end: 0.2, speaker: 0 },
        {
          word: "you",
          punctuated_word: "you",
          start: 0.2,
          end: 0.4,
          speaker: 0,
        },
        {
          word: "explain",
          punctuated_word: "explain",
          start: 0.4,
          end: 0.7,
          speaker: 0,
        },
        {
          word: "sharding",
          punctuated_word: "sharding?",
          start: 0.7,
          end: 1.1,
          speaker: 0,
        },
        {
          word: "Sure",
          punctuated_word: "Sure,",
          start: 1.2,
          end: 1.5,
          speaker: 1,
        },
        {
          word: "we",
          punctuated_word: "we",
          start: 1.5,
          end: 1.7,
          speaker: 1,
        },
        {
          word: "partition",
          punctuated_word: "partition",
          start: 1.7,
          end: 2.1,
          speaker: 1,
        },
        {
          word: "by",
          punctuated_word: "by",
          start: 2.1,
          end: 2.2,
          speaker: 1,
        },
        {
          word: "tenant",
          punctuated_word: "tenant",
          start: 2.2,
          end: 2.5,
          speaker: 1,
        },
        {
          word: "ID",
          punctuated_word: "ID.",
          start: 2.5,
          end: 2.8,
          speaker: 1,
        },
      ],
      startTime: 0,
      endTime: 2.8,
      speaker: 0,
      isFinal: true,
      timestamp: "2026-12-26T00:00:00.000Z",
    };

    const segments = [...makeWordHeavySegments(5, 15), multiSpeakerSeg];
    const originalWordCounts = segments.map((s) => s.words.length);

    persistSegments(segments);
    await flushMicrotasks();

    // Regression guard: persisted localStorage and IDB segments must have empty words arrays.
    const lsRaw = localStorageMap.get(STORAGE_KEY);
    assert.ok(lsRaw, "localStorage should contain persisted transcript");
    const lsParsed = JSON.parse(lsRaw) as TranscriptionSegment[];
    assert.equal(lsParsed.length, segments.length);
    for (const seg of lsParsed) {
      assert.deepEqual(
        seg.words,
        [],
        `localStorage segment ${seg.id} must have stripped words`,
      );
    }

    const idbSaved = idbStore.get(IDB_STORAGE_KEY) as TranscriptionSegment[];
    assert.ok(Array.isArray(idbSaved));
    assert.equal(idbSaved.length, segments.length);
    for (const seg of idbSaved) {
      assert.deepEqual(
        seg.words,
        [],
        `IDB segment ${seg.id} must have stripped words`,
      );
    }

    // In-memory segments must remain untouched so live speaker-turn splitting keeps working.
    assert.deepEqual(
      segments.map((s) => s.words.length),
      originalWordCounts,
    );
    const turns = groupIntoSpeakerTurns([multiSpeakerSeg]);
    assert.equal(turns.length, 2);
    assert.equal(turns[0].speaker, 0);
    assert.equal(turns[1].speaker, 1);
  });

  it("filters out interim segments in a single pass inside persistSegments", async () => {
    const segments = makeWordHeavySegments(3, 10);
    segments.push({
      ...makeWordHeavySegments(1, 5)[0],
      id: "interim-1",
      text: "still speaking...",
      isFinal: false,
    });

    persistSegments(segments);
    await flushMicrotasks();

    const loaded = loadPersistedSegments();
    assert.equal(loaded.length, 3);
    assert.ok(loaded.every((s) => s.isFinal !== false));
  });

  it("reduces 400-segment and 2000-segment payload size by >= 75% in a single JSON.stringify pass", async () => {
    const encoder = new TextEncoder();
    const segs400 = makeWordHeavySegments(400, 15);
    const unstrippedBytes400 = encoder.encode(JSON.stringify(segs400)).length;

    let stringifyCalls = 0;
    const origStringify = JSON.stringify;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls++;
      return origStringify(...args);
    }) as typeof JSON.stringify;

    try {
      persistSegments(segs400);
    } finally {
      JSON.stringify = origStringify;
    }
    await flushMicrotasks();

    assert.equal(
      stringifyCalls,
      1,
      "persistSegments should run single-pass JSON.stringify with zero retries",
    );

    const lsBytes400 = encoder.encode(
      localStorageMap.get(STORAGE_KEY) ?? "",
    ).length;
    const idbBytes400 = encoder.encode(
      JSON.stringify(idbStore.get(IDB_STORAGE_KEY)),
    ).length;
    assert.ok(lsBytes400 < MAX_PERSISTED_BYTES);
    assert.ok(
      lsBytes400 <= unstrippedBytes400 * 0.25,
      `expected >= 75% localStorage reduction: ${lsBytes400} vs ${unstrippedBytes400}`,
    );
    assert.ok(
      idbBytes400 <= unstrippedBytes400 * 0.25,
      `expected >= 75% IDB reduction: ${idbBytes400} vs ${unstrippedBytes400}`,
    );

    const segs2000 = makeWordHeavySegments(2000, 15);
    const unstrippedBytes2000 = encoder.encode(JSON.stringify(segs2000)).length;
    persistSegments(segs2000);
    await flushMicrotasks();

    const idbBytes2000 = encoder.encode(
      JSON.stringify(idbStore.get(IDB_STORAGE_KEY)),
    ).length;
    assert.ok(
      idbBytes2000 <= unstrippedBytes2000 * 0.25,
      `expected >= 75% IDB reduction for 2000 segments: ${idbBytes2000} vs ${unstrippedBytes2000}`,
    );
  });

  it("pre-trims oversized localStorage payloads without retry loops while preserving the latest segments", async () => {
    const largeText = "a".repeat(12_000);
    const hugeSegs: TranscriptionSegment[] = Array.from(
      { length: 200 },
      (_, i) => ({
        id: `huge-${i}`,
        text: largeText,
        words: [],
        startTime: i,
        endTime: i + 1,
        isFinal: true,
        timestamp: "2026-12-26T00:00:00.000Z",
      }),
    );

    let stringifyCalls = 0;
    const origStringify = JSON.stringify;
    JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
      stringifyCalls++;
      return origStringify(...args);
    }) as typeof JSON.stringify;

    try {
      persistSegments(hugeSegs);
    } finally {
      JSON.stringify = origStringify;
    }

    assert.equal(stringifyCalls, 1);
    const raw = localStorageMap.get(STORAGE_KEY) ?? "";
    assert.ok(raw.length <= MAX_PERSISTED_BYTES);
    const parsed = JSON.parse(raw) as TranscriptionSegment[];
    assert.ok(parsed.length > 0 && parsed.length < 200);
    assert.equal(parsed[parsed.length - 1].id, "huge-199");
  });
});

describe("serialized latest-wins IndexedDB write queue", () => {
  registerPersistenceHooks();
  it("never launches overlapping idb-keyval set() calls and coalesces intermediate snapshots", async () => {
    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    const writtenBatchIds: string[] = [];
    const gates: Deferred<void>[] = [];

    idbSetImpl = async (key, value) => {
      activeWrites++;
      maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
      const segs = value as TranscriptionSegment[];
      writtenBatchIds.push(segs[segs.length - 1]?.id ?? "empty");
      const gate = createDeferred<void>();
      gates.push(gate);
      try {
        await gate.promise;
        idbStore.set(key, value);
      } finally {
        activeWrites--;
      }
    };

    const snap1 = makeWordHeavySegments(1, 3);
    const snap2 = makeWordHeavySegments(2, 3);
    const snap3 = makeWordHeavySegments(3, 3);
    const snap4 = makeWordHeavySegments(4, 3);

    persistSegments(snap1);
    persistSegments(snap2);
    persistSegments(snap3);
    persistSegments(snap4);

    await flushMicrotasks();
    assert.equal(activeWrites, 1);
    assert.equal(maxConcurrentWrites, 1);
    assert.deepEqual(writtenBatchIds, ["segment-0"]);

    // Release first write -> queue should skip snap2 and snap3, writing only snap4.
    gates[0].resolve();
    await flushMicrotasks();

    assert.equal(activeWrites, 1);
    assert.equal(maxConcurrentWrites, 1);
    assert.deepEqual(writtenBatchIds, ["segment-0", "segment-3"]);

    gates[1].resolve();
    await flushMicrotasks();

    assert.equal(activeWrites, 0);
    assert.equal(maxConcurrentWrites, 1);
    const stored = idbStore.get(IDB_STORAGE_KEY) as TranscriptionSegment[];
    assert.equal(stored.length, 4);
    assert.equal(stored[3].id, "segment-3");
  });

  it("serializes clearPersistedSegments after an in-flight set() so cleared history is not resurrected", async () => {
    const gate = createDeferred<void>();
    const order: string[] = [];

    idbSetImpl = async (key, value) => {
      order.push("set:start");
      await gate.promise;
      idbStore.set(key, value);
      order.push("set:end");
    };
    idbDelImpl = async (key) => {
      order.push("del");
      idbStore.delete(key);
    };

    persistSegments(makeWordHeavySegments(2, 5));
    clearPersistedSegments();
    await flushMicrotasks();

    assert.deepEqual(order, ["set:start"]);
    gate.resolve();
    await flushMicrotasks();

    assert.deepEqual(order, ["set:start", "set:end", "del"]);
    assert.equal(idbStore.has(IDB_STORAGE_KEY), false);
    assert.equal(localStorageMap.has(STORAGE_KEY), false);
  });

  it("handles localStorage and IndexedDB failures non-fatally and keeps the queue healthy", async () => {
    localStorageThrowOnSet = true;
    let shouldReject = true;
    idbSetImpl = async (key, value) => {
      if (shouldReject) {
        throw new Error("IndexedDB quota error");
      }
      idbStore.set(key, value);
    };

    assert.doesNotThrow(() => {
      persistSegments(makeWordHeavySegments(2, 5));
    });
    await flushMicrotasks();

    shouldReject = false;
    localStorageThrowOnSet = false;
    persistSegments(makeWordHeavySegments(3, 5));
    await flushMicrotasks();

    assert.equal(loadPersistedSegments().length, 3);
    assert.equal((await loadPersistedSegmentsAsync()).length, 3);
  });
});

describe("createDeferredPersistScheduler", () => {
  registerPersistenceHooks();
  it("runs zero timers while idle and schedules debounced requestIdleCallback flushes when dirty", async () => {
    let flushCount = 0;
    const idleCallbacks: Array<{
      id: number;
      cb: () => void;
      timeout?: number;
    }> = [];
    const canceledIdleIds: number[] = [];
    let nextIdleId = 1;

    installMockWindow({
      requestIdleCallback: (cb: () => void, opts?: { timeout?: number }) => {
        const id = nextIdleId++;
        idleCallbacks.push({ id, cb, timeout: opts?.timeout });
        return id;
      },
      cancelIdleCallback: (id: number) => {
        canceledIdleIds.push(id);
      },
    });

    const scheduler = createDeferredPersistScheduler(
      () => {
        flushCount++;
      },
      { debounceMs: 25, idleTimeoutMs: 500 },
    );

    // Idle: zero pending work and zero callbacks.
    assert.equal(scheduler.hasPendingWork(), false);
    assert.equal(idleCallbacks.length, 0);
    assert.equal(flushCount, 0);

    // Multiple rapid dirty signals coalesce into a single debounce -> idle callback.
    scheduler.markDirtyAndSchedule();
    scheduler.markDirtyAndSchedule();
    scheduler.markDirtyAndSchedule();
    assert.equal(scheduler.hasPendingWork(), true);
    assert.equal(flushCount, 0);

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(idleCallbacks.length, 1);
    assert.equal(idleCallbacks[0].timeout, 500);
    assert.equal(flushCount, 0);

    // Executing the idle callback flushes once and leaves zero pending timers.
    idleCallbacks[0].cb();
    assert.equal(flushCount, 1);
    assert.equal(scheduler.hasPendingWork(), false);

    // flushNow() cancels pending idle work and flushes synchronously immediately.
    scheduler.markDirtyAndSchedule();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(idleCallbacks.length, 2);
    scheduler.flushNow();
    assert.equal(flushCount, 2);
    assert.deepEqual(canceledIdleIds, [idleCallbacks[1].id]);
    assert.equal(scheduler.hasPendingWork(), false);

    // Calling flushNow() when clean is a no-op.
    scheduler.flushNow();
    assert.equal(flushCount, 2);

    // cancel() clears dirty state and prevents flush.
    scheduler.markDirtyAndSchedule();
    scheduler.cancel();
    assert.equal(scheduler.hasPendingWork(), false);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(flushCount, 2);
  });

  it("falls back to flushing after debounce when requestIdleCallback is unavailable", async () => {
    installMockWindow();
    let flushCount = 0;
    const scheduler = createDeferredPersistScheduler(
      () => {
        flushCount++;
      },
      { debounceMs: 20 },
    );

    scheduler.markDirtyAndSchedule();
    assert.equal(flushCount, 0);
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(flushCount, 1);
    assert.equal(scheduler.hasPendingWork(), false);
  });
});

describe("backward compatibility", () => {
  registerPersistenceHooks();
  it("loads from ric.transcript.v1 and ric.transcript.idb.v1 and formats markdown", async () => {
    const segs = makeWordHeavySegments(4, 4);
    persistSegments(segs);
    await flushMicrotasks();

    const syncLoaded = loadPersistedSegments();
    assert.equal(syncLoaded.length, 4);
    assert.equal(syncLoaded[0].id, "segment-0");

    const asyncLoaded = await loadPersistedSegmentsAsync();
    assert.equal(asyncLoaded.length, 4);
    assert.equal(asyncLoaded[3].id, "segment-3");

    // Falls back to localStorage if IDB throws.
    idbGetImpl = async () => {
      throw new Error("IDB unavailable");
    };
    const fallbackLoaded = await loadPersistedSegmentsAsync();
    assert.equal(fallbackLoaded.length, 4);

    const md = formatTranscriptMarkdown(syncLoaded);
    assert.ok(md.includes("# Transcript"));
    assert.ok(md.includes("- `00:00`"));
  });
});
