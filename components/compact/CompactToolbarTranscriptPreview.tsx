"use client";

import { memo, useMemo } from "react";
import { overlayTextShadow } from "@/components/compact/compactTextStyles";
import { useOptionalTranscriptionData } from "@/components/TranscriptionContext";

interface CompactToolbarTranscriptPreviewProps {
  /** Optional override for isolated unit tests without TranscriptionProvider. */
  transcribedText?: string;
  onExpandTranscript?: () => void;
}

/**
 * Isolated subscriber to live transcribed text for the collapsed toolbar
 * preview snippet so CompactToolbar and CompactCopilot never re-render on
 * interim STT updates.
 */
export const CompactToolbarTranscriptPreview = memo(
  function CompactToolbarTranscriptPreview({
    transcribedText: transcribedTextProp,
    onExpandTranscript,
  }: CompactToolbarTranscriptPreviewProps) {
    const contextData = useOptionalTranscriptionData();
    const transcribedText =
      transcribedTextProp ?? contextData?.transcribedText ?? "";

    const collapsedTranscript = useMemo(
      () => transcribedText.replace(/\s+/g, " ").trim(),
      [transcribedText],
    );

    if (!collapsedTranscript) return null;

    const displayText =
      collapsedTranscript.length > 40
        ? `${collapsedTranscript.slice(0, 40)}…`
        : collapsedTranscript;

    return onExpandTranscript ? (
      <button
        type="button"
        onClick={onExpandTranscript}
        className={`hidden max-w-[32ch] truncate text-[10px] italic text-text-tertiary transition-colors hover:text-text-secondary sm:inline cursor-pointer ${overlayTextShadow}`}
        title={`${transcribedText}\n\nClick to expand live transcript`}
        aria-label="Expand live transcript"
      >
        {displayText}
      </button>
    ) : (
      <span
        className={`hidden max-w-[32ch] truncate text-[10px] italic text-text-tertiary sm:inline ${overlayTextShadow}`}
        title={transcribedText}
      >
        {displayText}
      </span>
    );
  },
);
