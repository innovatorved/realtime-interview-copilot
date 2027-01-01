"use client";

/**
 * Presentational dual-channel recorder controls.
 *
 * The live STT session, media streams and transcribed text live in
 * `TranscriptionProvider`. This component renders the Start/Stop control plus
 * independent `System · Interviewer` and `Mic · Me` channel toggles with live
 * audio level meters and keyboard shortcut hints (`Ctrl/Cmd+Shift+S` and `M`).
 */

import {
  Loader2,
  Mic,
  MicOff,
  MicOffIcon,
  Volume2,
  VolumeX,
} from "lucide-react";
import { memo, useId } from "react";
import {
  useAudioLevel,
  useMicAudioLevel,
  useTranscriptionActions,
  useTranscriptionSession,
  useTranscriptionSpeaking,
} from "@/components/TranscriptionContext";
import { ActionButton } from "@/components/ui/button";
import { formatShortcut } from "@/components/ui/Kbd";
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
    systemEnabled,
    micEnabled,
    micStatus,
    micError,
  } = useTranscriptionSession();
  const { isSpeaking } = useTranscriptionSpeaking();
  const { toggleSystemChannel, toggleMicChannel, startSession, stopSession } =
    useTranscriptionActions();
  const audioLevel = useAudioLevel();
  const micAudioLevel = useMicAudioLevel();

  const errorId = useId();
  const micErrorId = useId();
  const isLive = sessionState === "live";
  const micBlocked = micStatus === "denied" || micStatus === "unavailable";
  const micEffectivelyOn = micEnabled && !micBlocked;
  const distinctMicError =
    micError && micError !== errorMessage ? micError : null;

  const systemShortcut = formatShortcut(["Mod", "Shift", "S"]);
  const micShortcut = formatShortcut(["Mod", "Shift", "M"]);

  const systemTooltip = systemEnabled
    ? `Interviewer system audio ON — click or press ${systemShortcut} to pause`
    : `Interviewer system audio paused — click or press ${systemShortcut} to resume`;

  const micActionLabel = micEffectivelyOn
    ? `Your microphone (Me) ON — click or press ${micShortcut} to mute`
    : `Your microphone (Me) muted — click or press ${micShortcut} to enable`;
  const micTooltip = micError
    ? `${micError} Click or press ${micShortcut} to retry.`
    : micActionLabel;

  if (compact) {
    const label = isLive
      ? "Stop"
      : isReconnecting
        ? "Reconnecting"
        : isBusy
          ? "Starting"
          : "Start";
    const labelContext = isReconnecting
      ? "to transcription service — click to stop"
      : "transcription";
    const actionLabel = isReconnecting
      ? "Reconnecting to transcription service — click to stop"
      : isLive
        ? "Stop transcription"
        : isBusy
          ? "Starting transcription…"
          : "Start transcription";
    const tooltip = errorMessage
      ? `${actionLabel}: ${errorMessage}`
      : actionLabel;

    const canClickStop = isActive || isReconnecting;
    const isStarting = isBusy && !isReconnecting;
    const hasError =
      Boolean(errorMessage) && sessionState !== "live" && !isBusy;

    return (
      <div className="inline-flex shrink-0 items-center gap-1">
        <ActionButton
          size="sm"
          title={tooltip}
          label={label}
          labelContext={labelContext}
          labelVisibility="sm"
          aria-pressed={isActive || isReconnecting}
          aria-invalid={hasError || undefined}
          aria-describedby={errorMessage ? errorId : undefined}
          onClick={canClickStop ? stopSession : startSession}
          disabled={isStarting || !isClientReady}
          icon={
            isBusy ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : isLive || hasError ? (
              <MicOffIcon className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Mic className="h-3 w-3" aria-hidden="true" />
            )
          }
          trailing={
            <>
              {hasError && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-destructive ring-2 ring-surface-raised"
                />
              )}
              {isLive && systemEnabled && (
                <LevelMeter
                  level={audioLevel}
                  bars={3}
                  activeClassName={
                    isSpeaking ? "bg-accent" : "bg-destructive/80"
                  }
                  inactiveClassName="bg-destructive/25"
                  className="h-3"
                />
              )}
            </>
          }
          className={cn(
            "relative h-7 gap-1.5 px-2.5 text-[11px] font-semibold rounded-md border transition-all",
            isLive
              ? "bg-destructive-muted text-destructive border-destructive/30 hover:bg-destructive/20"
              : isBusy
                ? "bg-info/10 text-info border-info/25"
                : hasError
                  ? "bg-destructive-muted text-destructive border-destructive/50 hover:bg-destructive/20"
                  : "bg-accent-muted text-accent-text border-accent/30 hover:bg-accent/20",
          )}
        />

        {errorMessage && (
          <span
            id={errorId}
            role="alert"
            title={errorMessage}
            className="inline-flex h-7 max-w-[160px] sm:max-w-[220px] items-center rounded-md border border-destructive/35 bg-destructive-muted px-2 text-[10px] font-medium text-destructive"
          >
            <span className="truncate">{errorMessage}</span>
          </span>
        )}

        {isLive && (
          <>
            <button
              type="button"
              onClick={toggleSystemChannel}
              aria-pressed={systemEnabled}
              aria-label={systemTooltip}
              title={systemTooltip}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-md border px-1.5 text-[10px] font-medium transition-colors cursor-pointer",
                systemEnabled
                  ? "border-accent/30 bg-accent-muted text-accent-text hover:bg-accent/20"
                  : "border-border-default bg-surface-overlay/60 text-text-tertiary hover:text-text-secondary",
              )}
            >
              {systemEnabled ? (
                <Volume2 className="h-3 w-3" aria-hidden />
              ) : (
                <VolumeX className="h-3 w-3" aria-hidden />
              )}
            </button>
            <button
              type="button"
              onClick={() => void toggleMicChannel()}
              aria-pressed={micEffectivelyOn}
              aria-label={micActionLabel}
              aria-describedby={distinctMicError ? micErrorId : undefined}
              title={micTooltip}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-md border px-1.5 text-[10px] font-medium transition-colors cursor-pointer",
                micBlocked
                  ? "border-warning/35 bg-warning/10 text-warning hover:bg-warning/15"
                  : micEffectivelyOn
                    ? "border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/15"
                    : "border-border-default bg-surface-overlay/60 text-text-tertiary hover:text-text-secondary",
              )}
            >
              {micEffectivelyOn ? (
                <Mic className="h-3 w-3" aria-hidden />
              ) : (
                <MicOff className="h-3 w-3" aria-hidden />
              )}
            </button>
            {distinctMicError && (
              <span
                id={micErrorId}
                role="alert"
                title={distinctMicError}
                className="inline-flex h-7 max-w-[140px] sm:max-w-[200px] items-center rounded-md border border-warning/35 bg-warning/10 px-2 text-[10px] font-medium text-warning"
              >
                <span className="truncate">{distinctMicError}</span>
              </span>
            )}
          </>
        )}
      </div>
    );
  }

  const sourceHint = isElectron ? "System audio" : "Tab audio";
  const listenLabel = isReconnecting
    ? "Reconnecting — click to stop listening"
    : isLive
      ? "Stop listening"
      : isBusy
        ? "Starting transcription"
        : `Start listening (${sourceHint} + Mic)`;
  const listenTitle = errorMessage
    ? `${listenLabel}: ${errorMessage}`
    : listenLabel;

  const canClickStop = isActive || isReconnecting;
  const isStarting = isBusy && !isReconnecting;
  const hasFullError =
    Boolean(errorMessage) && sessionState !== "live" && !isBusy;

  const listenVisibleLabel = isReconnecting
    ? "Reconnecting (Stop)"
    : isBusy
      ? "Starting…"
      : isLive
        ? "Stop"
        : "Start Listening";
  const listenContext = isReconnecting
    ? "— click to stop listening"
    : isBusy
      ? "transcription"
      : isLive
        ? "listening"
        : `(${sourceHint} + Mic)`;

  return (
    <div className="inline-flex shrink-0 items-center gap-1.5">
      <ActionButton
        size="sm"
        title={listenTitle}
        label={listenVisibleLabel}
        labelContext={listenContext}
        aria-pressed={isActive || isReconnecting}
        aria-invalid={hasFullError || undefined}
        aria-describedby={errorMessage ? errorId : undefined}
        onClick={canClickStop ? stopSession : startSession}
        disabled={isStarting || !isClientReady}
        icon={
          isReconnecting || isBusy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : isLive ? (
            <span
              className="h-2 w-2 rounded-[2px] bg-destructive animate-pulse"
              aria-hidden="true"
            />
          ) : (
            <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )
        }
        className={cn(
          "h-8 px-3 text-xs font-semibold shrink-0 gap-1.5 rounded-md whitespace-nowrap border",
          isLive || isReconnecting
            ? "bg-destructive-muted text-destructive border-destructive/30 hover:bg-destructive/20"
            : hasFullError
              ? "bg-destructive-muted text-destructive border-destructive/50 hover:bg-destructive/20"
              : "bg-accent-muted text-accent-text border-accent/30 hover:bg-accent/20",
        )}
      />

      {/* System · Interviewer channel toggle */}
      <ActionButton
        variant="ghost"
        size="sm"
        onClick={toggleSystemChannel}
        aria-pressed={systemEnabled}
        title={systemTooltip}
        label="System · Interviewer"
        description={
          systemEnabled
            ? "Interviewer system audio is on. Click to pause"
            : "Interviewer system audio is paused. Click to resume"
        }
        shortcut={["Mod", "Shift", "S"]}
        shortcutPlacement="none"
        icon={
          systemEnabled ? (
            isLive ? (
              <LevelMeter
                level={audioLevel}
                bars={3}
                activeClassName={isSpeaking ? "bg-accent" : "bg-accent-text"}
                inactiveClassName="bg-accent/30"
                className="h-3"
              />
            ) : (
              <Volume2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )
          ) : (
            <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )
        }
        trailing={
          <span
            aria-hidden="true"
            className={cn(
              "font-mono text-[10px]",
              systemEnabled ? "text-accent-text/70" : "text-text-tertiary/70",
            )}
          >
            {systemShortcut}
          </span>
        }
        className={cn(
          "h-8 shrink-0 gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer",
          systemEnabled
            ? "border-accent/30 bg-accent-muted text-accent-text hover:bg-accent/20 hover:text-accent-text"
            : "border-border-default bg-surface-overlay/60 text-text-tertiary hover:bg-surface-overlay hover:text-text-secondary",
        )}
      />

      {/* Mic · Me channel toggle */}
      <ActionButton
        variant="ghost"
        size="sm"
        onClick={() => void toggleMicChannel()}
        aria-pressed={micEffectivelyOn}
        aria-describedby={distinctMicError ? micErrorId : undefined}
        title={micTooltip}
        label={micBlocked ? "Mic · Off" : "Mic · Me"}
        description={
          micEffectivelyOn
            ? "Your microphone is on. Click to mute"
            : "Your microphone is muted. Click to enable"
        }
        shortcut={["Mod", "Shift", "M"]}
        shortcutPlacement="none"
        icon={
          micEffectivelyOn ? (
            isLive && micStatus === "active" ? (
              <LevelMeter
                level={micAudioLevel}
                bars={3}
                activeClassName="bg-sky-300"
                inactiveClassName="bg-sky-300/30"
                className="h-3"
              />
            ) : (
              <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )
          ) : (
            <MicOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )
        }
        trailing={
          <span
            aria-hidden="true"
            className={cn(
              "font-mono text-[10px]",
              micBlocked
                ? "text-warning/75"
                : micEffectivelyOn
                  ? "text-sky-300/70"
                  : "text-text-tertiary/70",
            )}
          >
            {micShortcut}
          </span>
        }
        className={cn(
          "h-8 shrink-0 gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer",
          micBlocked
            ? "border-warning/35 bg-warning/10 text-warning hover:bg-warning/15 hover:text-warning"
            : micEffectivelyOn
              ? "border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/15 hover:text-sky-300"
              : "border-border-default bg-surface-overlay/60 text-text-tertiary hover:bg-surface-overlay hover:text-text-secondary",
        )}
      />

      {errorMessage && (
        <p
          id={errorId}
          role="alert"
          className="max-w-xs rounded-md border border-destructive/35 bg-destructive-muted px-2.5 py-1 text-[11px] leading-snug text-destructive break-words whitespace-normal"
        >
          {errorMessage}
        </p>
      )}
      {distinctMicError && (
        <p
          id={micErrorId}
          role="alert"
          className="max-w-xs rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1 text-[11px] leading-snug text-warning break-words whitespace-normal"
        >
          {distinctMicError}
        </p>
      )}
    </div>
  );
});

export default RecorderTranscriber;
