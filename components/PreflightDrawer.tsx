"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  ExternalLink,
  Loader2,
  RotateCcw,
  Volume2,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SettingsSection } from "@/components/settings/constants";
import { Button } from "@/components/ui/button";
import { useDialogFocusRestore } from "@/components/ui/modal";
import type { ByokStatus, ScreenAccessStatus } from "@/electron";
import { useAudioLoopbackSelfTest } from "@/hooks/useAudioLoopbackSelfTest";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { scrubSecrets } from "@/lib/api-errors";
import {
  ELECTRON_STORED_TOKEN,
  getByok,
  isByokReady,
  resolveSttConfig,
} from "@/lib/byok-local";
import { DEFAULT_OPENAI_BASE_URL, inferProviderName } from "@/lib/byok-shared";
import { testLlmConnection, testSttConnection } from "@/lib/byok-stt-test";
import {
  areAllPreflightChecksPassed,
  type ConnectionCheckStatus,
  computeByokFingerprint,
  detectPreflightPlatform,
  getOsAudioGuidance,
  levelToSegmentCount,
  type PreflightPlatform,
  savePreflightVerified,
} from "@/lib/preflight";
import { cn } from "@/lib/utils";

interface PreflightDrawerProps {
  open: boolean;
  status: ByokStatus | null;
  isElectron: boolean;
  isTranscribing: boolean;
  onClose: () => void;
  onEditSettings: (section: SettingsSection) => void;
  onStartLiveCopilot: () => Promise<void> | void;
  onStopLiveCopilot?: () => void;
  onTryMockInterview?: () => void;
  onVerified?: () => void;
}

interface ConnectionCheckState {
  state: ConnectionCheckStatus;
  latencyMs?: number;
  message?: string;
}

const TOTAL_METER_SEGMENTS = 16;

export function PreflightDrawer({
  open,
  status,
  isElectron,
  isTranscribing,
  onClose,
  onEditSettings,
  onStartLiveCopilot,
  onStopLiveCopilot,
  onTryMockInterview,
  onVerified,
}: PreflightDrawerProps) {
  const [platform, setPlatform] = useState<PreflightPlatform>("web");
  const [screenAccess, setScreenAccess] = useState<ScreenAccessStatus | null>(
    null,
  );
  const [showMacRelaunch, setShowMacRelaunch] = useState(false);
  const [llmCheck, setLlmCheck] = useState<ConnectionCheckState>({
    state: "idle",
  });
  const [sttCheck, setSttCheck] = useState<ConnectionCheckState>({
    state: "idle",
  });

  const selfTest = useAudioLoopbackSelfTest();
  const {
    status: selfTestStatus,
    level: selfTestLevel,
    dbLabel: selfTestDbLabel,
    secondsLeft: selfTestSecondsLeft,
    audioDetected: selfTestAudioDetected,
    silentWarning: selfTestSilentWarning,
    errorMessage: selfTestErrorMessage,
    start: startSelfTest,
    stop: stopSelfTest,
  } = selfTest;

  const autoTestedKeyRef = useRef<string>("");
  const llmCheckRunIdRef = useRef(0);
  const sttCheckRunIdRef = useRef(0);
  const { onOpenAutoFocus, onCloseAutoFocus } = useDialogFocusRestore();

  useEffect(() => {
    return () => {
      llmCheckRunIdRef.current += 1;
      sttCheckRunIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setPlatform(detectPreflightPlatform());
  }, []);

  // Release temporary MediaStream tracks and AudioContext whenever drawer closes.
  useEffect(() => {
    if (!open) {
      stopSelfTest();
    }
  }, [open, stopSelfTest]);

  // Poll macOS Screen Recording permission while drawer is open.
  useEffect(() => {
    if (!open || !isElectron || platform !== "darwin") {
      setScreenAccess(platform === "darwin" && isElectron ? null : "granted");
      return;
    }
    const api = window.electronAPI;
    if (!api?.screen?.getAccess) return;

    let cancelled = false;
    const check = async () => {
      try {
        const next = await api.screen.getAccess();
        if (!cancelled) {
          setScreenAccess(next);
          if (next === "granted") setShowMacRelaunch(false);
        }
      } catch {
        /* ignore */
      }
    };
    void check();
    const timer = window.setInterval(() => {
      if (!document.hidden) void check();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, isElectron, platform]);

  const llmConfigured = Boolean(status?.openai);
  const sttConfigured =
    status?.sttProvider === "deepgram"
      ? Boolean(status.deepgram)
      : Boolean(
          status?.openaiStt
            ? status.openaiStt.effectiveKeyConfigured
            : status?.openai,
        );
  const byokReady = isByokReady(status);

  const guidance = useMemo(
    () => getOsAudioGuidance(platform, isElectron),
    [platform, isElectron],
  );

  const osAudioReady =
    !isElectron || platform !== "darwin" || screenAccess === "granted";

  const activeLlmLabel = useMemo(() => {
    if (!status?.openai) return "Not configured";
    const activeSaved = status.llmProviders?.find(
      (p) => p.id === status.activeLlmProviderId,
    );
    return activeSaved?.name || inferProviderName(status.openai.baseUrl);
  }, [status]);

  const activeSttLabel = useMemo(() => {
    if (!status) return "Not configured";
    if (status.sttProvider === "deepgram") {
      if (!status.deepgram) return "Deepgram · Not configured";
      const model = status.deepgram.model || "nova-3";
      return `Deepgram ${model}`;
    }
    if (!sttConfigured) return "OpenAI STT · Not configured";
    const model = status.openaiStt?.model || "gpt-live-transcribe";
    return `OpenAI ${model}`;
  }, [status, sttConfigured]);

  const runLlmCheck = useCallback(async () => {
    const runId = ++llmCheckRunIdRef.current;
    if (!status?.openai) {
      setLlmCheck({
        state: "failed",
        message: "Add an AI Provider API key in Settings.",
      });
      return;
    }
    setLlmCheck({ state: "testing" });
    try {
      const runtime = await getByok();
      if (runId !== llmCheckRunIdRef.current) return;
      const token = window.electronAPI?.byok?.testLlm
        ? ELECTRON_STORED_TOKEN
        : runtime.openai?.token || "";
      if (!token) {
        setLlmCheck({
          state: "failed",
          message: "AI Provider API key is missing.",
        });
        return;
      }
      const res = await testLlmConnection({
        baseUrl: status.openai.baseUrl || DEFAULT_OPENAI_BASE_URL,
        apiKey: token,
        model: status.openai.modelName,
        providerId: status.activeLlmProviderId ?? undefined,
      });
      if (runId !== llmCheckRunIdRef.current) return;
      setLlmCheck({
        state: res.ok ? "passed" : "failed",
        latencyMs: res.latencyMs,
        message: scrubSecrets(res.message),
      });
    } catch (err) {
      if (runId !== llmCheckRunIdRef.current) return;
      setLlmCheck({
        state: "failed",
        message: scrubSecrets(err instanceof Error ? err.message : String(err)),
      });
    }
  }, [status]);

  const runSttCheck = useCallback(async () => {
    const runId = ++sttCheckRunIdRef.current;
    if (!status || !sttConfigured) {
      setSttCheck({
        state: "failed",
        message: "Configure a Speech-to-Text key in Settings.",
      });
      return;
    }
    setSttCheck({ state: "testing" });
    try {
      const runtime = await getByok();
      if (runId !== sttCheckRunIdRef.current) return;
      const resolved = resolveSttConfig(runtime);
      const res = await testSttConnection({
        provider: resolved.provider,
        baseUrl: resolved.baseUrl,
        apiKey: window.electronAPI?.byok?.testStt
          ? ELECTRON_STORED_TOKEN
          : resolved.token,
        model: resolved.model,
        useLlmKey:
          resolved.provider === "openai"
            ? (status.openaiStt?.useLlmKey ?? true)
            : undefined,
      });
      if (runId !== sttCheckRunIdRef.current) return;
      trackAnalyticsEvent("byok_connection_tested", {
        category: "stt",
        provider: resolved.provider,
        model: resolved.model,
        ok: res.ok,
        latency_ms:
          typeof res.latencyMs === "number" ? res.latencyMs : undefined,
      });
      setSttCheck({
        state: res.ok ? "passed" : "failed",
        latencyMs: res.latencyMs,
        message: scrubSecrets(res.message),
      });
    } catch (err) {
      if (runId !== sttCheckRunIdRef.current) return;
      setSttCheck({
        state: "failed",
        message: scrubSecrets(err instanceof Error ? err.message : String(err)),
      });
    }
  }, [status, sttConfigured]);

  // Reset check states if status changes while drawer is open.
  const statusSignature = useMemo(() => {
    if (!status) return "none";
    return `${status.activeLlmProviderId || ""}:${computeByokFingerprint(status)}`;
  }, [status]);

  useEffect(() => {
    if (!open) return;
    if (autoTestedKeyRef.current === statusSignature) return;
    autoTestedKeyRef.current = statusSignature;
    llmCheckRunIdRef.current += 1;
    sttCheckRunIdRef.current += 1;
    setLlmCheck({ state: "idle" });
    setSttCheck({ state: "idle" });
    if (llmConfigured) {
      void runLlmCheck();
    }
    if (sttConfigured) {
      void runSttCheck();
    }
  }, [
    open,
    statusSignature,
    llmConfigured,
    sttConfigured,
    runLlmCheck,
    runSttCheck,
  ]);

  // Persist verification record once all four checks pass.
  const allChecksPassed = areAllPreflightChecksPassed({
    llmConfigured,
    llmCheckState: llmCheck.state,
    sttConfigured,
    sttCheckState: sttCheck.state,
    osAudioReady,
    selfTestStatus,
  });

  useEffect(() => {
    if (!open || !allChecksPassed || !status) return;
    savePreflightVerified(status, platform);
    onVerified?.();
  }, [open, allChecksPassed, status, platform, onVerified]);

  const handleOpenOsSettings = async () => {
    const api = window.electronAPI;
    if (!api?.screen?.openSettings) return;
    if (platform === "darwin") {
      setShowMacRelaunch(true);
      await api.screen.triggerPrompt?.();
    }
    await api.screen.openSettings();
  };

  const handleRelaunch = async () => {
    try {
      await window.electronAPI?.appRelaunch?.();
    } catch {
      /* ignore */
    }
  };

  const handleRunAudioCheck = () => {
    if (selfTestStatus === "running") {
      stopSelfTest();
      return;
    }
    if (isTranscribing) {
      onStopLiveCopilot?.();
    }
    void startSelfTest();
  };

  const isAnyCheckRunning =
    llmCheck.state === "testing" ||
    sttCheck.state === "testing" ||
    selfTestStatus === "running";

  const handleRunAllChecks = () => {
    if (llmConfigured) {
      void runLlmCheck();
    }
    if (sttConfigured) {
      void runSttCheck();
    }
    if (selfTestStatus !== "running") {
      if (isTranscribing) {
        onStopLiveCopilot?.();
      }
      void startSelfTest();
    }
  };

  const handleSkip = () => {
    stopSelfTest();
    onClose();
  };

  const handleStartCopilot = async () => {
    // Always release temporary self-test tracks before starting live STT.
    stopSelfTest();
    if (allChecksPassed && status) {
      savePreflightVerified(status, platform);
      onVerified?.();
    }
    onClose();
    await onStartLiveCopilot();
  };

  const handleEdit = (section: SettingsSection) => {
    stopSelfTest();
    onClose();
    onEditSettings(section);
  };

  const handleTryMock = () => {
    stopSelfTest();
    onClose();
    onTryMockInterview?.();
  };

  const activeSegments = levelToSegmentCount(
    selfTestLevel,
    TOTAL_METER_SEGMENTS,
  );
  const showWarningBanner =
    selfTestSilentWarning ||
    selfTestStatus === "warning" ||
    selfTestStatus === "error";
  const canStartCopilot =
    byokReady &&
    osAudioReady &&
    sttCheck.state !== "failed" &&
    llmCheck.state !== "failed" &&
    selfTestStatus !== "running";

  const meterStatusText =
    selfTestStatus === "running"
      ? `${selfTestDbLabel} · Listening (${selfTestSecondsLeft}s left)`
      : selfTestStatus === "passed"
        ? `${selfTestDbLabel} · System audio verified`
        : selfTestStatus === "warning" || selfTestStatus === "error"
          ? `${selfTestDbLabel} · No audio detected`
          : "0.0 dB · Ready to test (5s)";

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleSkip();
        }
      }}
    >
      <Dialog.Portal>
        {/* Subtle dark scrim */}
        <Dialog.Overlay
          data-clickable
          className="fixed inset-0 z-[70] bg-surface-base/65 backdrop-blur-[1px]"
        />

        {/* Right-hand slide-over drawer */}
        <Dialog.Content
          asChild
          data-clickable
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <aside
            className={cn(
              "fixed inset-y-0 right-0 z-[70] flex h-full w-full max-w-[480px] flex-col border-l border-border-default bg-surface-raised shadow-[0_8px_24px_rgba(0,0,0,0.45)] focus:outline-none",
              isElectron && "pt-8",
            )}
          >
            {/* Header */}
            <div className="flex shrink-0 items-start justify-between border-b border-border-subtle px-6 py-4">
              <div>
                <Dialog.Title asChild>
                  <h1
                    id="preflight-drawer-title"
                    className="text-lg font-semibold tracking-tight text-text-primary"
                  >
                    Preflight Check
                  </h1>
                </Dialog.Title>
                <Dialog.Description className="mt-0.5 text-[13px] text-text-secondary">
                  Verify keys and meeting audio before your call
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close Preflight Check"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>

            {/* Body: Four sequential checklist cards */}
            <div className="flex-1 space-y-2.5 overflow-y-auto px-6 py-4 custom-scrollbar">
              <div className="flex items-center justify-between gap-2 pb-0.5">
                <span className="text-[11px] font-medium uppercase tracking-wider text-text-tertiary">
                  Readiness checklist
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isAnyCheckRunning}
                  onClick={handleRunAllChecks}
                  className="h-7 gap-1.5 px-2 text-xs text-text-secondary hover:text-text-primary"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden />
                  Run all checks
                </Button>
              </div>

              {/* Card 1: AI Provider */}
              <div
                className={cn(
                  "flex items-center justify-between gap-3 rounded-xl border bg-surface-elevated p-4",
                  !llmConfigured || llmCheck.state === "failed"
                    ? "border-warning/50"
                    : "border-border-default",
                )}
              >
                <div className="flex min-w-0 items-start gap-3">
                  <ChecklistStatusIcon
                    status={
                      llmCheck.state === "testing"
                        ? "testing"
                        : !llmConfigured
                          ? "warning"
                          : llmCheck.state === "failed"
                            ? "failed"
                            : llmCheck.state === "passed"
                              ? "passed"
                              : "idle"
                    }
                  />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-text-primary">
                      AI Provider
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-text-secondary">
                      <span className="truncate">{activeLlmLabel}</span>
                      <span className="text-text-tertiary">·</span>
                      {llmCheck.state === "testing" ? (
                        <span className="text-text-secondary">Testing...</span>
                      ) : !llmConfigured ? (
                        <span className="text-warning">Needs action</span>
                      ) : llmCheck.state === "failed" ? (
                        <span className="text-destructive">
                          {llmCheck.message || "Connection failed"}
                        </span>
                      ) : llmCheck.state === "passed" ? (
                        <>
                          <span className="text-accent-text">Connected</span>
                          {typeof llmCheck.latencyMs === "number" && (
                            <>
                              <span className="text-text-tertiary">·</span>
                              <span className="font-mono text-[11px] tabular-nums text-accent-text">
                                {llmCheck.latencyMs}ms
                              </span>
                            </>
                          )}
                        </>
                      ) : (
                        <span className="text-text-secondary">
                          Configured · Not tested
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {llmConfigured && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={llmCheck.state === "testing"}
                      onClick={() => void runLlmCheck()}
                      className="h-7 px-2 text-xs"
                    >
                      {llmCheck.state === "testing" ? "..." : "Test"}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => handleEdit("llm")}
                    className="h-7 px-2.5 text-xs"
                  >
                    {llmConfigured ? "Edit" : "Configure"}
                  </Button>
                </div>
              </div>

              {/* Card 2: Speech-to-Text */}
              <div
                className={cn(
                  "flex items-center justify-between gap-3 rounded-xl border bg-surface-elevated p-4",
                  !sttConfigured || sttCheck.state === "failed"
                    ? "border-warning/50"
                    : "border-border-default",
                )}
              >
                <div className="flex min-w-0 items-start gap-3">
                  <ChecklistStatusIcon
                    status={
                      sttCheck.state === "testing"
                        ? "testing"
                        : !sttConfigured
                          ? "warning"
                          : sttCheck.state === "failed"
                            ? "failed"
                            : sttCheck.state === "passed"
                              ? "passed"
                              : "idle"
                    }
                  />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-text-primary">
                      Speech-to-Text
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-text-secondary">
                      <span className="truncate">{activeSttLabel}</span>
                      <span className="text-text-tertiary">·</span>
                      {sttCheck.state === "testing" ? (
                        <span className="text-text-secondary">Testing...</span>
                      ) : !sttConfigured ? (
                        <span className="text-warning">Needs action</span>
                      ) : sttCheck.state === "failed" ? (
                        <span className="text-destructive">
                          {sttCheck.message || "Connection failed"}
                        </span>
                      ) : sttCheck.state === "passed" ? (
                        <>
                          <span className="text-accent-text">Connected</span>
                          {typeof sttCheck.latencyMs === "number" && (
                            <>
                              <span className="text-text-tertiary">·</span>
                              <span className="font-mono text-[11px] tabular-nums text-accent-text">
                                {sttCheck.latencyMs}ms
                              </span>
                            </>
                          )}
                        </>
                      ) : (
                        <span className="text-text-secondary">
                          Ready to test
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {sttConfigured && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={sttCheck.state === "testing"}
                      onClick={() => void runSttCheck()}
                      className="h-7 px-2 text-xs"
                    >
                      {sttCheck.state === "testing"
                        ? "..."
                        : sttCheck.state === "passed"
                          ? "Retest"
                          : "Test"}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => handleEdit("stt")}
                    className="h-7 px-2.5 text-xs"
                  >
                    {sttConfigured ? "Edit" : "Configure"}
                  </Button>
                </div>
              </div>

              {/* Card 3: OS Audio Setup */}
              <div
                className={cn(
                  "rounded-xl border bg-surface-elevated p-4",
                  osAudioReady ? "border-border-default" : "border-warning/60",
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <ChecklistStatusIcon
                      status={osAudioReady ? "passed" : "warning"}
                    />
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-text-primary">
                        {guidance.title}
                      </div>
                      <div className="mt-0.5 text-[12px] text-text-secondary">
                        {osAudioReady
                          ? guidance.readySummary
                          : guidance.actionSummary}
                      </div>
                    </div>
                  </div>
                  {isElectron && guidance.settingsButtonLabel && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleOpenOsSettings()}
                      className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                    >
                      <ExternalLink className="h-3 w-3" aria-hidden />
                      {guidance.settingsButtonLabel}
                    </Button>
                  )}
                </div>

                {(!osAudioReady || platform === "linux") && (
                  <ul className="mt-3 space-y-1.5 border-t border-border-subtle pt-2.5 text-[12px] text-text-secondary">
                    {guidance.steps.map((step, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded bg-surface-overlay font-mono text-[10px] text-text-primary">
                          {idx + 1}
                        </span>
                        <span>
                          <span className="font-medium text-text-primary">
                            {step.title}:
                          </span>{" "}
                          {step.body}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {isElectron &&
                  platform === "darwin" &&
                  showMacRelaunch &&
                  !osAudioReady && (
                    <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-xs text-text-primary">
                      <span>Toggled it on? Relaunch to apply permission.</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => void handleRelaunch()}
                        className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden />
                        Relaunch
                      </Button>
                    </div>
                  )}
              </div>

              {/* Card 4: System Audio Self-Test */}
              <div
                className={cn(
                  "space-y-3 rounded-xl border bg-surface-elevated p-4 transition-colors",
                  showWarningBanner
                    ? "border-warning/70"
                    : selfTestStatus === "passed"
                      ? "border-accent/50"
                      : "border-warning/50",
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    {selfTestStatus === "passed" ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-accent-text" />
                    ) : showWarningBanner ? (
                      <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
                    ) : (
                      <Volume2 className="h-4 w-4 shrink-0 text-warning" />
                    )}
                    <span className="text-[13px] font-medium text-text-primary">
                      System Audio Self-Test
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={handleRunAudioCheck}
                    className="h-7 shrink-0 px-2.5 text-xs"
                  >
                    {selfTestStatus === "running"
                      ? "Stop Check"
                      : selfTestStatus === "passed"
                        ? "Run Again"
                        : "Run 5s Audio Check"}
                  </Button>
                </div>

                {/* Live Horizontal 16-Segment Audio Level Meter */}
                <div className="space-y-2 rounded-lg border border-border-subtle bg-surface-inset p-2.5">
                  <div
                    className="flex h-3 items-end gap-1"
                    role="meter"
                    aria-label="System audio level"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(selfTestLevel * 100)}
                  >
                    {Array.from({ length: TOTAL_METER_SEGMENTS }).map(
                      (_, i) => {
                        const active = i < activeSegments;
                        const barColor = !active
                          ? "bg-surface-overlay"
                          : selfTestAudioDetected || selfTestStatus === "passed"
                            ? i >= 12
                              ? "bg-warning"
                              : "bg-accent"
                            : "bg-warning/70";
                        const barHeight = active
                          ? Math.min(
                              12,
                              5 + Math.round((i / TOTAL_METER_SEGMENTS) * 7),
                            )
                          : 4;
                        return (
                          <div
                            key={i}
                            className={cn(
                              "flex-1 rounded-sm transition-all duration-75",
                              barColor,
                            )}
                            style={{ height: `${barHeight}px` }}
                          />
                        );
                      },
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        "font-mono text-[11px] tabular-nums",
                        selfTestStatus === "passed"
                          ? "text-accent-text"
                          : showWarningBanner || selfTestStatus === "running"
                            ? "text-warning"
                            : "text-text-secondary",
                      )}
                    >
                      {meterStatusText}
                    </span>
                    <span className="font-mono text-[11px] text-text-tertiary">
                      {guidance.captureMethodLabel}
                    </span>
                  </div>
                </div>

                {/* Amber Fix-before-starting blocker banner */}
                {showWarningBanner && (
                  <div
                    role="alert"
                    className="space-y-1.5 rounded-lg border border-warning/35 bg-warning/10 p-3"
                  >
                    <div className="text-xs font-medium text-warning">
                      Fix before starting:{" "}
                      {selfTestErrorMessage || "No system audio detected"}
                    </div>
                    <ul className="list-inside list-disc space-y-1 text-[12px] text-text-secondary">
                      {guidance.silentRecoveryTips.map((tip, idx) => (
                        <li key={idx}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>

            {/* Sticky Footer */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border-subtle bg-surface-raised px-6 py-3.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleSkip}
              >
                Skip for now
              </Button>
              <div className="flex items-center gap-2">
                {onTryMockInterview && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleTryMock}
                  >
                    Try Mock Interview
                  </Button>
                )}
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={!canStartCopilot}
                  onClick={() => void handleStartCopilot()}
                >
                  Start Live Copilot
                </Button>
              </div>
            </div>
          </aside>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ChecklistStatusIcon({
  status,
}: {
  status: "idle" | "passed" | "warning" | "failed" | "testing";
}) {
  if (status === "idle") {
    return (
      <Circle
        data-checklist-status="idle"
        className="mt-0.5 h-4 w-4 shrink-0 text-text-tertiary"
      />
    );
  }
  if (status === "testing") {
    return (
      <Loader2
        data-checklist-status="testing"
        className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-text-secondary"
      />
    );
  }
  if (status === "passed") {
    return (
      <CheckCircle2
        data-checklist-status="passed"
        className="mt-0.5 h-4 w-4 shrink-0 text-accent-text"
      />
    );
  }
  if (status === "failed") {
    return (
      <XCircle
        data-checklist-status="failed"
        className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
      />
    );
  }
  return (
    <AlertTriangle
      data-checklist-status="warning"
      className="mt-0.5 h-4 w-4 shrink-0 text-warning"
    />
  );
}
