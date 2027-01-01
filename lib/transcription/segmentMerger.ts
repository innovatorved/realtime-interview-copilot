/** Pure merge and split-state helpers for live-transcription segments.
 *
 *  Finalized transcript history is stored separately from bounded per-channel
 *  (`"system" | "mic"`) interim state so high-frequency interim STT updates
 *  run in O(1) without scanning or cloning historical segments. */

import type { AudioChannel, TranscriptionSegment } from "@/lib/types";

export type InterimSegmentsMap = Record<
  AudioChannel,
  TranscriptionSegment | null
>;

export const EMPTY_INTERIM_SEGMENTS: InterimSegmentsMap = Object.freeze({
  system: null,
  mic: null,
});

const EMPTY_SEGMENTS: TranscriptionSegment[] = [];

/** Resolve which interim channel slot a segment belongs to.
 *  Legacy segments without channel/role metadata default to `"system"`. */
export function resolveInterimChannel(
  segment: Pick<TranscriptionSegment, "audioChannel" | "speakerRole">,
): AudioChannel {
  if (segment.audioChannel === "mic" || segment.speakerRole === "candidate") {
    return "mic";
  }
  return "system";
}

/** Build an O(1) segment-id to array-index lookup map for finalized history. */
export function buildSegmentIndexMap(
  segments: readonly TranscriptionSegment[],
): Map<string, number> {
  const indexById = new Map<string, number>();
  for (let i = 0; i < segments.length; i++) {
    indexById.set(segments[i].id, i);
  }
  return indexById;
}

/** Upsert a finalized segment using an O(1) id-to-index map.
 *  Idempotent if invoked twice with the same `prev` (e.g. React StrictMode). */
export function upsertFinalizedSegment(
  prev: readonly TranscriptionSegment[],
  indexById: Map<string, number>,
  incoming: TranscriptionSegment,
): TranscriptionSegment[] {
  const existingIdx = indexById.get(incoming.id);
  if (
    existingIdx !== undefined &&
    existingIdx < prev.length &&
    prev[existingIdx]?.id === incoming.id
  ) {
    const updated = prev.slice();
    updated[existingIdx] = incoming;
    return updated;
  }
  indexById.set(incoming.id, prev.length);
  return [...prev, incoming];
}

/** Return the 0–2 active interim segments ordered chronologically by startTime. */
export function getActiveInterimSegments(
  interim: InterimSegmentsMap,
): TranscriptionSegment[] {
  const { system, mic } = interim;
  if (system && mic) {
    return mic.startTime < system.startTime ? [mic, system] : [system, mic];
  }
  if (system) return [system];
  if (mic) return [mic];
  return EMPTY_SEGMENTS;
}

/** Count active interim segments (0, 1, or 2) in O(1) with zero allocation. */
export function countActiveInterimSegments(
  interim: InterimSegmentsMap,
): number {
  return (interim.system ? 1 : 0) + (interim.mic ? 1 : 0);
}

/** Combine finalized history and active interim segments on demand.
 *  Returns `finalized` directly when no interim segments are active. */
export function combineSegments(
  finalized: TranscriptionSegment[],
  interim: InterimSegmentsMap,
): TranscriptionSegment[] {
  const { system, mic } = interim;
  if (!system && !mic) {
    return finalized;
  }
  if (system && mic) {
    return mic.startTime < system.startTime
      ? [...finalized, mic, system]
      : [...finalized, system, mic];
  }
  return [...finalized, (system ?? mic) as TranscriptionSegment];
}

/** Join finalized transcript text and active interim system text on demand. */
export function joinTranscriptText(
  finalizedText: string,
  interimSystemText: string,
): string {
  if (!interimSystemText) return finalizedText;
  if (!finalizedText) return interimSystemText;
  return `${finalizedText} ${interimSystemText}`;
}

export function mergeSegments(
  prev: readonly TranscriptionSegment[],
  incoming: TranscriptionSegment,
): TranscriptionSegment[] {
  for (let i = prev.length - 1; i >= 0; i--) {
    if (prev[i].id === incoming.id) {
      const updated = prev.slice();
      updated[i] = incoming;
      return updated;
    }
  }
  return [...prev, incoming];
}
