"use client";

/**
 * Presentational recorder controls.
 *
 * The live STT session, media stream and transcribed text live in
 * `TranscriptionProvider`. This component renders the buttons / live
 * audio level indicator and dispatches start/stop into the provider.
 */

import { Loader2, Mic, MicOffIcon } from "lucide-react";
import { memo } from "react";
import {
  useAudioLevel,
  useTranscriptionActions,
  useTranscriptionSession,
  useTranscriptionSpeaking,
} from "@/components/TranscriptionContext";
import { Button } from "@/components/ui/button";
import { LevelMeter } from "@/components/ui/LevelMeter";
import { cn } from "@/lib/utils";

interface RecorderTranscriberProps {
  /**
   * Slim icon-sized variant suitable for the compact toolbar.
   */
  compact?: boolean;
}

const RecorderTranscriber = memo(function RecorderTranscriber({
  compact = false,
}: RecorderTranscriberProps) {
  const {
    sessionState,
    errorMessage,
    isElectron,
    isClientReady,
    isActive,
    isBusy,
    isReconnecting,
  } = useTranscriptionSession();
  const { isSpeaking } = useTranscriptionSpeaking();
  const { startSession, stopSession } = useTranscriptionActions();
  const audioLevel = useAudioLevel();

  if (compact) {
    const label =
      sessionState === "live"
        ? "Stop"
        : isReconnecting
          ? "Reconnecting"
          : isBusy
            ? "Starting"
            : "Start";
    const tooltip = errorMessage
      ? errorMessage
      : isReconnecting
        ? "Reconnecting to transcription service…"
        : sessionState === "live"
          ? "Recording — click to stop"
          : isBusy
            ? "Starting transcription…"
            : "Start transcription";

    const canClickStop = isActive || isReconnecting;
    const isStarting = isBusy && !isReconnecting;

    return (
      <Button
        type="button"
        size="sm"
        title={tooltip}
        aria-label={tooltip}
        onClick={canClickStop ? stopSession : startSession}
        disabled={isStarting || !isClientReady}
        className={cn(
          "h-7 gap-1.5 px-2.5 text-[11px] font-semibold rounded-md border transition-all",
          sessionState === "live"
            ? "bg-destructive-muted text-destructive border-destructive/30 hover:bg-destructive/20"
            : isBusy
              ? "bg-info/10 text-info border-info/25"
              : "bg-accent-muted text-accent-text border-accent/30 hover:bg-accent/20",
        )}
      >
        {isBusy ? (
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        ) : sessionState === "live" ? (
          <MicOffIcon className="h-3 w-3" aria-hidden />
        ) : (
          <Mic className="h-3 w-3" aria-hidden />
        )}
        <span className="hidden sm:inline">{label}</span>
        {sessionState === "live" && (
          <LevelMeter
            level={audioLevel}
            bars={3}
            activeClassName={isSpeaking ? "bg-accent" : "bg-destructive/80"}
            inactiveClassName="bg-destructive/25"
            className="h-3"
          />
        )}
      </Button>
    );
  }

  const sourceHint = isElectron ? "System audio" : "Tab audio";
  const listenTitle = errorMessage
    ? errorMessage
    : sessionState === "live"
      ? "Stop listening"
      : isBusy
        ? "Starting transcription…"
        : `Start listening (${sourceHint})`;

  const canClickStop = isActive || isReconnecting;
  const isStarting = isBusy && !isReconnecting;

  return (
    <Button
      type="button"
      size="sm"
      title={errorMessage ?? listenTitle}
      aria-label={listenTitle}
      onClick={canClickStop ? stopSession : startSession}
      disabled={isStarting || !isClientReady}
      className={cn(
        "h-8 px-3 text-xs font-semibold shrink-0 gap-1.5 rounded-md whitespace-nowrap border",
        sessionState === "live" || isReconnecting
          ? "bg-destructive-muted text-destructive border-destructive/30 hover:bg-destructive/20"
          : "bg-accent-muted text-accent-text border-accent/30 hover:bg-accent/20",
      )}
    >
      {isReconnecting ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          Reconnecting (Stop)
        </>
      ) : isBusy ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          Starting…
        </>
      ) : sessionState === "live" ? (
        <>
          <MicOffIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>Stop</span>
          <LevelMeter
            level={audioLevel}
            bars={4}
            activeClassName={isSpeaking ? "bg-accent" : "bg-destructive/80"}
            inactiveClassName="bg-destructive/25"
            className="ml-0.5 h-3"
          />
        </>
      ) : (
        <>
          <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden />
          Start Listening
        </>
      )}
    </Button>
  );
});

export default RecorderTranscriber;
