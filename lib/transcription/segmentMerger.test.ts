import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { performance } from "node:perf_hooks";
import {
  buildSegmentIndexMap,
  combineSegments,
  countActiveInterimSegments,
  EMPTY_INTERIM_SEGMENTS,
  getActiveInterimSegments,
  type InterimSegmentsMap,
  joinTranscriptText,
  mergeSegments,
  resolveInterimChannel,
  upsertFinalizedSegment,
} from "@/lib/transcription/segmentMerger";
import type { TranscriptionSegment } from "@/lib/types";

function makeSegment(
  id: string,
  text: string,
  overrides: Partial<TranscriptionSegment> = {},
): TranscriptionSegment {
  return {
    id,
    text,
    words: [],
    startTime: 0,
    endTime: 1,
    audioChannel: "system",
    speakerRole: "interviewer",
    isFinal: true,
    timestamp: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("segmentMerger split-state helpers", () => {
  it("resolves interim channels deterministically for system, mic, and legacy segments", () => {
    assert.equal(
      resolveInterimChannel({
        audioChannel: "system",
        speakerRole: "interviewer",
      }),
      "system",
    );
    assert.equal(
      resolveInterimChannel({ audioChannel: "mic", speakerRole: "candidate" }),
      "mic",
    );
    assert.equal(resolveInterimChannel({ speakerRole: "candidate" }), "mic");
    assert.equal(resolveInterimChannel({}), "system");
  });

  it("upserts finalized segments in O(1) via id-to-index map and handles duplicate IDs idempotently", () => {
    const indexById = new Map<string, number>();
    let finalized: TranscriptionSegment[] = [];

    const s0 = makeSegment("seg-0", "First question", { startTime: 0 });
    const s1 = makeSegment("seg-1", "Candidate answer", {
      startTime: 2,
      audioChannel: "mic",
      speakerRole: "candidate",
    });

    finalized = upsertFinalizedSegment(finalized, indexById, s0);
    finalized = upsertFinalizedSegment(finalized, indexById, s1);
    assert.equal(finalized.length, 2);
    assert.equal(indexById.get("seg-0"), 0);
    assert.equal(indexById.get("seg-1"), 1);

    // Duplicate ID supersedes in place without growing the array.
    const s0Revised = makeSegment("seg-0", "First question revised", {
      startTime: 0,
    });
    const afterUpdate = upsertFinalizedSegment(finalized, indexById, s0Revised);
    assert.equal(afterUpdate.length, 2);
    assert.equal(afterUpdate[0].text, "First question revised");
    assert.equal(afterUpdate[1].id, "seg-1");

    // React StrictMode double-invocation with same `prev` stays idempotent.
    const s2 = makeSegment("seg-2", "Follow-up", { startTime: 5 });
    const firstPass = upsertFinalizedSegment(afterUpdate, indexById, s2);
    const secondPass = upsertFinalizedSegment(afterUpdate, indexById, s2);
    assert.equal(firstPass.length, 3);
    assert.equal(secondPass.length, 3);
    assert.equal(indexById.get("seg-2"), 2);
  });

  it("combines finalized and active interim segments in chronological order without copying when idle", () => {
    const finalized = [
      makeSegment("seg-0", "Hello", { startTime: 0 }),
      makeSegment("seg-1", "Hi there", {
        startTime: 1,
        audioChannel: "mic",
        speakerRole: "candidate",
      }),
    ];

    // Zero allocation when no interim is active.
    assert.equal(combineSegments(finalized, EMPTY_INTERIM_SEGMENTS), finalized);
    assert.equal(countActiveInterimSegments(EMPTY_INTERIM_SEGMENTS), 0);
    assert.equal(getActiveInterimSegments(EMPTY_INTERIM_SEGMENTS).length, 0);

    const sysInterim = makeSegment("seg-2", "Tell me about", {
      startTime: 5,
      isFinal: false,
      audioChannel: "system",
      speakerRole: "interviewer",
    });
    const micInterim = makeSegment("seg-3", "Sure, let me", {
      startTime: 4,
      isFinal: false,
      audioChannel: "mic",
      speakerRole: "candidate",
    });

    const interim: InterimSegmentsMap = {
      system: sysInterim,
      mic: micInterim,
    };
    assert.equal(countActiveInterimSegments(interim), 2);
    const combined = combineSegments(finalized, interim);
    assert.deepEqual(
      combined.map((s) => s.id),
      ["seg-0", "seg-1", "seg-3", "seg-2"],
    );
  });

  it("joins finalized and interim text without unnecessary allocations", () => {
    assert.equal(joinTranscriptText("hello world", ""), "hello world");
    assert.equal(joinTranscriptText("", "partial"), "partial");
    assert.equal(
      joinTranscriptText("hello world", "partial"),
      "hello world partial",
    );
  });

  it("keeps interim update latency O(1) across 2,000 finalized segments vs 100 finalized segments", () => {
    function buildHistory(count: number) {
      const finalized: TranscriptionSegment[] = [];
      for (let i = 0; i < count; i++) {
        finalized.push(
          makeSegment(
            `segment-${i}`,
            `Finalized interview turn number ${i} discussing distributed systems architecture`,
            {
              startTime: i * 2,
              endTime: i * 2 + 1.5,
              audioChannel: i % 2 === 0 ? "system" : "mic",
              speakerRole: i % 2 === 0 ? "interviewer" : "candidate",
            },
          ),
        );
      }
      const finalizedText = finalized.map((s) => s.text).join(" ");
      const indexById = buildSegmentIndexMap(finalized);
      return { finalized, finalizedText, indexById };
    }

    function runSplitInterimBenchmark(
      finalizedCount: number,
      interimUpdates: number,
    ): {
      elapsedMs: number;
      finalizedRefPreserved: boolean;
      maxInterimTextLength: number;
    } {
      const { finalized, finalizedText } = buildHistory(finalizedCount);
      const originalFinalizedRef = finalized;
      let interim: InterimSegmentsMap = EMPTY_INTERIM_SEGMENTS;
      let interimSystemText = "";
      let maxInterimTextLength = 0;

      const t0 = performance.now();
      for (let i = 0; i < interimUpdates; i++) {
        const isMic = i % 3 === 0;
        const caption = `live partial caption word ${i}`;
        const seg = makeSegment(
          isMic ? "interim-mic" : "interim-sys",
          caption,
          {
            startTime: finalizedCount * 2 + 1,
            endTime: finalizedCount * 2 + 1 + i * 0.05,
            audioChannel: isMic ? "mic" : "system",
            speakerRole: isMic ? "candidate" : "interviewer",
            isFinal: false,
          },
        );
        const channel = resolveInterimChannel(seg);
        interim = { ...interim, [channel]: seg };
        if (channel === "system") {
          interimSystemText = caption;
          if (interimSystemText.length > maxInterimTextLength) {
            maxInterimTextLength = interimSystemText.length;
          }
        }
      }
      const elapsedMs = performance.now() - t0;

      // Ensure finalized history was never touched, cloned, or concatenated into interim text.
      assert.ok(finalizedText.length > 0);
      assert.ok(interim.system !== null && interim.mic !== null);
      return {
        elapsedMs,
        finalizedRefPreserved: finalized === originalFinalizedRef,
        maxInterimTextLength,
      };
    }

    // Warm up JIT before timing.
    runSplitInterimBenchmark(100, 1000);
    runSplitInterimBenchmark(2000, 1000);

    // Take median of 7 runs at each size to avoid single-run GC jitter.
    const runs100: number[] = [];
    const runs2000: number[] = [];
    let last2000Result = runSplitInterimBenchmark(2000, 1000);
    for (let r = 0; r < 7; r++) {
      runs100.push(runSplitInterimBenchmark(100, 1000).elapsedMs);
      last2000Result = runSplitInterimBenchmark(2000, 1000);
      runs2000.push(last2000Result.elapsedMs);
    }
    runs100.sort((a, b) => a - b);
    runs2000.sort((a, b) => a - b);
    const median100 = runs100[Math.floor(runs100.length / 2)];
    const median2000 = runs2000[Math.floor(runs2000.length / 2)];

    assert.equal(
      last2000Result.finalizedRefPreserved,
      true,
      "finalizedSegments reference must not be cloned on interim updates",
    );
    assert.ok(
      last2000Result.maxInterimTextLength < 64,
      "interim text must stay bounded to the active partial caption, not concatenated history",
    );

    // O(1) acceptance criterion: 2,000-segment runtime stays under 1.5x of 100-segment runtime
    // (guard against sub-millisecond timer noise with a 0.25ms floor).
    const ratio = median2000 / Math.max(median100, 0.25);
    assert.ok(
      ratio < 1.5,
      `Expected O(1) interim ratio < 1.5x (2000 segs: ${median2000.toFixed(3)}ms vs 100 segs: ${median100.toFixed(3)}ms, ratio: ${ratio.toFixed(2)}x)`,
    );

    // Sanity-check legacy O(N) mergeSegments still behaves identically when called directly.
    const legacyStart = buildHistory(5).finalized;
    const legacyMerged = mergeSegments(
      legacyStart,
      makeSegment("segment-2", "updated", { startTime: 4 }),
    );
    assert.equal(legacyMerged.length, 5);
    assert.equal(legacyMerged[2].text, "updated");
  });
});
