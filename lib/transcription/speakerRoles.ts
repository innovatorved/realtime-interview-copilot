/** Pure helpers for dual-channel speaker role resolution and filtering. */

import type { SpeakerRole, TranscriptionSegment } from "@/lib/types";

/** Resolve deterministic speaker role from segment metadata (explicit role or channel). */
export function resolveSegmentSpeakerRole(
  segment: Pick<TranscriptionSegment, "speakerRole" | "audioChannel">,
): SpeakerRole | null {
  if (
    segment.speakerRole === "interviewer" ||
    segment.speakerRole === "candidate"
  ) {
    return segment.speakerRole;
  }
  if (segment.audioChannel === "system") return "interviewer";
  if (segment.audioChannel === "mic") return "candidate";
  return null;
}

/** True when the segment came from the candidate's microphone channel. */
export function isCandidateSegment(
  segment: Pick<TranscriptionSegment, "speakerRole" | "audioChannel">,
): boolean {
  return resolveSegmentSpeakerRole(segment) === "candidate";
}

/** True when the segment is eligible as interviewer speech (excludes candidate mic speech;
 *  treats legacy segments without channel metadata as interviewer-eligible). */
export function isInterviewerSegment(
  segment: Pick<TranscriptionSegment, "speakerRole" | "audioChannel">,
): boolean {
  return !isCandidateSegment(segment);
}

/** Return only non-candidate segments without mutating the original array. */
export function filterInterviewerSegments(
  segments: readonly TranscriptionSegment[],
): TranscriptionSegment[] {
  return segments.filter(isInterviewerSegment);
}

/** Human-readable speaker label for UI badges, prompts, and Markdown export. */
export function getSegmentSpeakerLabel(
  segment: Pick<
    TranscriptionSegment,
    "speakerRole" | "audioChannel" | "speaker"
  >,
): string | null {
  const role = resolveSegmentSpeakerRole(segment);
  if (role === "interviewer") return "Interviewer";
  if (role === "candidate") return "Me";
  if (typeof segment.speaker === "number") {
    return `Speaker ${segment.speaker + 1}`;
  }
  return null;
}
