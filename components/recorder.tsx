"use client";

/**
 * Presentational dual-channel recorder controls.
 *
 * The live STT session, media streams and transcribed text live in
 * `TranscriptionProvider`. This component renders the Start/Stop control,
 * independent `System · Interviewer` toggle, split `Mic · Me` toggle + inline
 * microphone device picker popover, one-click circular-arrow reconnect button,
 * live audio level meters, non-blocking audio recovery status, and dynamic
 * keyboard shortcut hints (`Alt+Shift+S` and `M` by default) in both full and
 * compact toolbars.
 */

import {
  ChevronDown,
  Loader2,
  Mic,
  MicOff,
  MicOffIcon,
  RefreshCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { memo, useCallback, useId, useRef, useState } from "react";
import { MicPickerPopover } from "@/components/MicPickerPopover";
import {
  useAudioLevel,
  useMicAudioLevel,
  useTranscriptionActions,
  useTranscriptionSession,
  useTranscriptionSpeaking,
} from "@/components/TranscriptionContext";
import { ActionButton } from "@/components/ui/button";
import { LevelMeter } from "@/components/ui/LevelMeter";
import { useActiveShortcuts } from "@/hooks/useActiveShortcuts";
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
    isSystemPaused,
    systemEnabled,
    micEnabled,
    micStatus,
    micError,
    selectedMicDeviceId,
    activeMicDeviceId,
    activeMicLabel,
    audioRecoveryNotice,
    disconnectedMicLabel,
  } = useTranscriptionSession();
  const { isSpeaking } = useTranscriptionSpeaking();
  const {
    toggleSystemChannel,
    toggleMicChannel,
    reconnectAudio,
    setMicDeviceId,
    startSession,
    stopSession,
  } = useTranscriptionActions();
  const audioLevel = useAudioLevel();
  const micAudioLevel = useMicAudioLevel();

  const [micPickerOpen, setMicPickerOpen] = useState(false);
  const [isReconnectPending, setIsReconnectPending] = useState(false);
  const micAnchorRef = useRef<HTMLDivElement | null>(null);

  const errorId = useId();
  const micErrorId = useId();
  const recoveryStatusId = useId();

  const isLive = sessionState === "live";
  const micBlocked = micStatus === "denied" || micStatus === "unavailable";
  const micEffectivelyOn = micEnabled && !micBlocked;
  const distinctMicError =
    micError && micError !== errorMessage ? micError : null;
  const distinctRecoveryNotice =
    audioRecoveryNotice &&
    audioRecoveryNotice !== errorMessage &&
    audioRecoveryNotice !== distinctMicError
      ? audioRecoveryNotice
      : null;

  const { getFormatted, getKeys } = useActiveShortcuts();
  const systemShortcut = getFormatted("toggle-system-audio");
  const micShortcut = getFormatted("toggle-mic-audio");
  const systemShortcutKeys = getKeys("toggle-system-audio");
  const micShortcutKeys = getKeys("toggle-mic-audio");

  const systemTooltip = isSystemPaused
    ? "System audio paused — click Reconnect to resume"
    : systemEnabled
      ? `Interviewer system audio ON — click or press ${systemShortcut} to pause`
      : `Interviewer system audio paused — click or press ${systemShortcut} to resume`;

  const micActionLabel = micEffectivelyOn
    ? `Your microphone (Me) ON — click or press ${micShortcut} to mute`
    : `Your microphone (Me) muted — click or press ${micShortcut} to enable`;
  const micTooltip = micError
    ? `${micError} Click or press ${micShortcut} to retry.`
    : activeMicLabel
      ? `${micActionLabel} (${activeMicLabel})`
      : micActionLabel;

  const needsReconnectAttention = isSystemPaused || micBlocked;
  const reconnectTooltip = isSystemPaused
    ? "System audio paused — click to reconnect"
    : "Audio issues? Click to reconnect";

  const handleReconnectClick = useCallback(async () => {
    setIsReconnectPending(true);
    try {
      await reconnectAudio();
    } finally {
      setIsReconnectPending(false);
    }
  }, [reconnectAudio]);

  const handleCloseMicPicker = useCallback(() => {
    setMicPickerOpen(false);
  }, []);

  const canClickStop = isActive || isReconnecting;
  const isStarting = isBusy && !isReconnecting;
  const isSpinningReconnect = isReconnecting || isReconnectPending;

  if (compact) {
    const label = isLive
      ? "Stop"
      : isSystemPaused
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
      : isLive || isSystemPaused
        ? "Stop transcription"
        : isBusy
          ? "Starting transcription…"
          : "Start transcription";
    const tooltip = errorMessage
      ? `${actionLabel}: ${errorMessage}`
      : actionLabel;

    const hasError =
      Boolean(errorMessage) &&
      sessionState !== "live" &&
      sessionState !== "paused" &&
      !isBusy;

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
            ) : isLive || isSystemPaused || hasError ? (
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
            isLive || isSystemPaused
              ? "bg-destructive-muted text-destructive border-destructive/30 hover:bg-destructive/20"
              : isBusy
                ? "bg-info/10 text-info border-info/25"
                : hasError
                  ? "bg-destructive-muted text-destructive border-destructive/50 hover:bg-destructive/20"
                  : "bg-accent-muted text-accent-text border-accent/30 hover:bg-accent/20",
          )}
        />

        {(isLive || isSystemPaused) && (
          <button
            type="button"
            onClick={
              isSystemPaused
                ? () => void handleReconnectClick()
                : toggleSystemChannel
            }
            aria-pressed={systemEnabled && !isSystemPaused}
            aria-label={systemTooltip}
            title={systemTooltip}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-md border px-1.5 text-[10px] font-medium transition-colors cursor-pointer",
              isSystemPaused
                ? "border-warning/40 bg-warning/15 text-warning hover:bg-warning/20"
                : systemEnabled
                  ? "border-accent/30 bg-accent-muted text-accent-text hover:bg-accent/20"
                  : "border-border-default bg-surface-overlay/60 text-text-tertiary hover:text-text-secondary",
            )}
          >
            {systemEnabled && !isSystemPaused ? (
              <Volume2 className="h-3 w-3" aria-hidden />
            ) : (
              <VolumeX className="h-3 w-3" aria-hidden />
            )}
          </button>
        )}

        {/* Compact split Mic toggle + inline device picker trigger */}
        <div
          ref={micAnchorRef}
          className={cn(
            "inline-flex h-7 shrink-0 items-center overflow-hidden rounded-md border transition-colors",
            micBlocked
              ? "border-warning/35 bg-warning/10 text-warning"
              : micEffectivelyOn
                ? "border-sky-500/30 bg-sky-500/10 text-sky-300"
                : "border-border-default bg-surface-overlay/60 text-text-tertiary",
          )}
        >
          <button
            type="button"
            onClick={() => void toggleMicChannel()}
            aria-pressed={micEffectivelyOn}
            aria-label={micActionLabel}
            aria-describedby={distinctMicError ? micErrorId : undefined}
            title={micTooltip}
            className="inline-flex h-full items-center gap-1 px-1.5 text-[10px] font-medium transition-colors hover:bg-white/5 cursor-pointer"
          >
            {micEffectivelyOn ? (
              <Mic className="h-3 w-3" aria-hidden />
            ) : (
              <MicOff className="h-3 w-3" aria-hidden />
            )}
          </button>
          <button
            type="button"
            onClick={() => setMicPickerOpen((open) => !open)}
            aria-label="Select microphone"
            aria-haspopup="dialog"
            aria-expanded={micPickerOpen}
            title="Select microphone input"
            className={cn(
              "inline-flex h-full items-center justify-center border-l px-1 transition-colors hover:bg-white/10 cursor-pointer",
              micBlocked
                ? "border-warning/30"
                : micEffectivelyOn
                  ? "border-sky-500/25"
                  : "border-border-subtle",
            )}
          >
            <ChevronDown
              className={cn(
                "h-3 w-3 transition-transform",
                micPickerOpen && "rotate-180",
              )}
              aria-hidden="true"
            />
          </button>
        </div>

        {/* Compact one-click circular-arrow reconnect button */}
        <button
          type="button"
          onClick={() => void handleReconnectClick()}
          disabled={isStarting || isReconnectPending || !isClientReady}
          aria-label="Reconnect audio"
          title={reconnectTooltip}
          className={cn(
            "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45",
            needsReconnectAttention
              ? "border-warning/45 bg-warning/15 text-warning hover:bg-warning/25"
              : "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
          )}
        >
          <RefreshCw
            className={cn("h-3 w-3", isSpinningReconnect && "animate-spin")}
            aria-hidden="true"
          />
        </button>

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
        {distinctRecoveryNotice && (
          <span
            id={recoveryStatusId}
            role="status"
            title={distinctRecoveryNotice}
            className="inline-flex h-7 max-w-[160px] sm:max-w-[220px] items-center rounded-md border border-warning/35 bg-warning/10 px-2 text-[10px] font-medium text-warning"
          >
            <span className="truncate">{distinctRecoveryNotice}</span>
          </span>
        )}

        <MicPickerPopover
          open={micPickerOpen}
          anchorRef={micAnchorRef}
          selectedDeviceId={selectedMicDeviceId}
          activeDeviceId={activeMicDeviceId}
          activeDeviceLabel={activeMicLabel}
          disconnectedDeviceLabel={disconnectedMicLabel}
          recoveryNotice={audioRecoveryNotice}
          onSelect={setMicDeviceId}
          onClose={handleCloseMicPicker}
        />
      </div>
    );
  }

  const sourceHint = isElectron ? "System audio" : "Tab audio";
  const listenLabel = isReconnecting
    ? "Reconnecting — click to stop listening"
    : isLive || isSystemPaused
      ? "Stop listening"
      : isBusy
        ? "Starting transcription"
        : `Start listening (${sourceHint} + Mic)`;
  const listenTitle = errorMessage
    ? `${listenLabel}: ${errorMessage}`
    : listenLabel;

  const hasFullError =
    Boolean(errorMessage) &&
    sessionState !== "live" &&
    sessionState !== "paused" &&
    !isBusy;

  const listenVisibleLabel = isReconnecting
    ? "Reconnecting (Stop)"
    : isBusy
      ? "Starting…"
      : isLive || isSystemPaused
        ? "Stop"
        : "Start Listening";
  const listenContext = isReconnecting
    ? "— click to stop listening"
    : isBusy
      ? "transcription"
      : isLive || isSystemPaused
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
          ) : isLive || isSystemPaused ? (
            <span
              className={cn(
                "h-2 w-2 rounded-[2px] bg-destructive",
                isLive &&
                  "animate-pulse motion-reduce:animate-none motion-reduce:opacity-100",
              )}
              aria-hidden="true"
            />
          ) : (
            <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )
        }
        className={cn(
          "h-8 px-3 text-xs font-semibold shrink-0 gap-1.5 rounded-md whitespace-nowrap border",
          isLive || isSystemPaused || isReconnecting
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
        onClick={
          isSystemPaused
            ? () => void handleReconnectClick()
            : toggleSystemChannel
        }
        aria-pressed={systemEnabled && !isSystemPaused}
        title={systemTooltip}
        label={isSystemPaused ? "System · Paused" : "System · Interviewer"}
        description={
          isSystemPaused
            ? "System audio is paused. Click to reconnect"
            : systemEnabled
              ? "Interviewer system audio is on. Click to pause"
              : "Interviewer system audio is paused. Click to resume"
        }
        shortcut={!isSystemPaused ? systemShortcutKeys : undefined}
        shortcutPlacement="none"
        icon={
          isSystemPaused ? (
            <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : systemEnabled ? (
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
          !isSystemPaused ? (
            <span
              aria-hidden="true"
              className={cn(
                "font-mono text-[10px]",
                systemEnabled ? "text-accent-text/70" : "text-text-tertiary",
              )}
            >
              {systemShortcut}
            </span>
          ) : undefined
        }
        className={cn(
          "h-8 shrink-0 gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer",
          isSystemPaused
            ? "border-warning/40 bg-warning/15 text-warning hover:bg-warning/20 hover:text-warning"
            : systemEnabled
              ? "border-accent/30 bg-accent-muted text-accent-text hover:bg-accent/20 hover:text-accent-text"
              : "border-border-default bg-surface-overlay/60 text-text-tertiary hover:bg-surface-overlay hover:text-text-secondary",
        )}
      />

      {/* Split Mic · Me channel toggle + inline microphone selector */}
      <div
        ref={micAnchorRef}
        className={cn(
          "inline-flex h-8 shrink-0 items-center overflow-hidden rounded-md border transition-colors",
          micBlocked
            ? "border-warning/35 bg-warning/10 text-warning"
            : micEffectivelyOn
              ? "border-sky-500/30 bg-sky-500/10 text-sky-300"
              : "border-border-default bg-surface-overlay/60 text-text-tertiary",
        )}
      >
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
          shortcut={micShortcutKeys}
          shortcutPlacement="none"
          icon={
            micEffectivelyOn ? (
              (isLive || isSystemPaused) && micStatus === "active" ? (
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
                    : "text-text-tertiary",
              )}
            >
              {micShortcut}
            </span>
          }
          className="h-full gap-1.5 rounded-none border-0 pl-2.5 pr-2 text-xs font-medium whitespace-nowrap text-inherit transition-colors hover:bg-white/5 hover:text-inherit cursor-pointer"
        />
        <button
          type="button"
          onClick={() => setMicPickerOpen((open) => !open)}
          aria-label="Select microphone"
          aria-haspopup="dialog"
          aria-expanded={micPickerOpen}
          title="Select microphone input"
          className={cn(
            "inline-flex h-full items-center justify-center border-l px-1.5 transition-colors hover:bg-white/10 cursor-pointer",
            micBlocked
              ? "border-warning/30"
              : micEffectivelyOn
                ? "border-sky-500/25"
                : "border-border-subtle",
          )}
        >
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 transition-transform",
              micPickerOpen && "rotate-180",
            )}
            aria-hidden="true"
          />
        </button>
      </div>

      {/* Circular-arrow one-click Reconnect Audio button */}
      <button
        type="button"
        onClick={() => void handleReconnectClick()}
        disabled={isStarting || isReconnectPending || !isClientReady}
        aria-label="Reconnect audio"
        title={reconnectTooltip}
        className={cn(
          "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45",
          needsReconnectAttention
            ? "border-warning/45 bg-warning/15 text-warning hover:bg-warning/25"
            : "border-border-default bg-surface-overlay/60 text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
        )}
      >
        <RefreshCw
          className={cn("h-3.5 w-3.5", isSpinningReconnect && "animate-spin")}
          aria-hidden="true"
        />
      </button>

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
      {distinctRecoveryNotice && (
        <p
          id={recoveryStatusId}
          role="status"
          className="max-w-xs rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1 text-[11px] leading-snug text-warning break-words whitespace-normal"
        >
          {distinctRecoveryNotice}
        </p>
      )}

      <MicPickerPopover
        open={micPickerOpen}
        anchorRef={micAnchorRef}
        selectedDeviceId={selectedMicDeviceId}
        activeDeviceId={activeMicDeviceId}
        activeDeviceLabel={activeMicLabel}
        disconnectedDeviceLabel={disconnectedMicLabel}
        recoveryNotice={audioRecoveryNotice}
        onSelect={setMicDeviceId}
        onClose={handleCloseMicPicker}
      />
    </div>
  );
});

export default RecorderTranscriber;
