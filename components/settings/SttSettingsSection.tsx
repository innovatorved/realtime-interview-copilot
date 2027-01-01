"use client";

import {
  Check,
  CheckCircle2,
  Loader2,
  PlugZap,
  Save,
  Trash2,
  XCircle,
} from "lucide-react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { useEffect, useMemo, useRef, useState } from "react";
import { useOptionalInterviewContext } from "@/components/InterviewContextProvider";
import { usePauseTimingPreset } from "@/components/TranscriptionContext";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { scrubSecrets } from "@/lib/api-errors";
import {
  type ByokRuntime,
  type ByokStatus,
  ELECTRON_STORED_TOKEN,
  getByok,
  type SttProvider,
  setByok,
} from "@/lib/byok-local";
import { normalizeCustomVocabulary, sanitizeApiKey } from "@/lib/byok-shared";
import { testSttConnection } from "@/lib/byok-stt-test";
import { PAUSE_TIMING_PRESETS } from "@/lib/transcription/pauseTimingPresets";
import {
  extractProfileVocabulary,
  MAX_STT_VOCABULARY_TERMS,
  resolveSttVocabulary,
  sanitizeVocabularyTerm,
} from "@/lib/transcription/sttVocabulary";
import { cn } from "@/lib/utils";
import { CustomVocabularyPanel } from "./CustomVocabularyPanel";
import {
  DG_DEFAULT_BASE,
  DG_DEFAULT_LANGUAGE,
  DG_DEFAULT_MODEL,
  DG_LANGUAGE_OPTIONS,
  DG_MODEL_OPTIONS,
  OAI_DEFAULT_BASE,
  OAI_STT_DEFAULT_MODEL,
  OAI_STT_MODEL_OPTIONS,
} from "./constants";

type SttFieldErrorKey =
  | "oaiSttBase"
  | "oaiSttKey"
  | "oaiModelCustom"
  | "dgBase"
  | "dgModelCustom"
  | "dgKey";
type SttFieldErrors = Partial<Record<SttFieldErrorKey, string>>;

interface SttTestResult {
  ok: boolean;
  message: string;
}

interface RunSttConnectionTestParams {
  provider: SttProvider;
  baseUrl: string;
  resolveToken: (runtime: ByokRuntime) => string;
  missingKeyMessage: string;
  model: string | undefined;
  analyticsModelFallback?: string;
  useLlmKey?: boolean;
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
  setTestResult: (result: SttTestResult | null) => void;
  setTesting: (testing: boolean) => void;
}

async function runSttConnectionTest({
  provider,
  baseUrl,
  resolveToken,
  missingKeyMessage,
  model,
  analyticsModelFallback,
  useLlmKey,
  onError,
  onInfo,
  setTestResult,
  setTesting,
}: RunSttConnectionTestParams): Promise<void> {
  onError(null);
  onInfo(null);
  setTestResult(null);

  setTesting(true);
  try {
    const runtime = await getByok();
    const token = resolveToken(runtime);

    if (!token) {
      setTestResult({
        ok: false,
        message: missingKeyMessage,
      });
      return;
    }

    const res = await testSttConnection({
      provider,
      baseUrl,
      apiKey: token,
      model,
      ...(useLlmKey !== undefined ? { useLlmKey } : {}),
    });
    trackAnalyticsEvent("byok_connection_tested", {
      category: "stt",
      provider,
      model: model || analyticsModelFallback,
      ok: res.ok,
      latency_ms: typeof res.latencyMs === "number" ? res.latencyMs : undefined,
    });
    setTestResult({
      ok: res.ok,
      message: res.ok
        ? `Connected · ${typeof res.latencyMs === "number" ? `${res.latencyMs}ms` : "OK"}`
        : scrubSecrets(res.message),
    });
  } catch (err) {
    setTestResult({
      ok: false,
      message: scrubSecrets(err instanceof Error ? err.message : String(err)),
    });
  } finally {
    setTesting(false);
  }
}

interface SttProviderActionBarProps {
  saving: boolean;
  testing: boolean;
  canSetActive: boolean;
  isSwitching: boolean;
  canRemove: boolean;
  confirmingRemove: boolean;
  removeLabel: string;
  testResult: SttTestResult | null;
  onTest: () => void;
  onSetActive: () => void;
  onStartRemove: () => void;
  onConfirmRemove: () => void;
  onCancelRemove: () => void;
}

function SttProviderActionBar({
  saving,
  testing,
  canSetActive,
  isSwitching,
  canRemove,
  confirmingRemove,
  removeLabel,
  testResult,
  onTest,
  onSetActive,
  onStartRemove,
  onConfirmRemove,
  onCancelRemove,
}: SttProviderActionBarProps) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="mr-1.5 h-3.5 w-3.5" />
          )}
          Save
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={testing || saving}
          onClick={onTest}
        >
          {testing ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <PlugZap className="mr-1.5 h-3.5 w-3.5" />
          )}
          Test Connection
        </Button>
        {canSetActive && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={isSwitching}
            onClick={onSetActive}
          >
            {isSwitching ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Check className="mr-1.5 h-3.5 w-3.5" />
            )}
            Set Active
          </Button>
        )}
        {canRemove &&
          (!confirmingRemove ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto"
              onClick={onStartRemove}
            >
              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
              {removeLabel}
            </Button>
          ) : (
            <div className="ml-auto flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={onConfirmRemove}
              >
                Confirm remove
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={onCancelRemove}
              >
                Cancel
              </Button>
            </div>
          ))}
      </div>
      {testResult && (
        <div
          role={testResult.ok ? "status" : "alert"}
          className={cn(
            "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
            testResult.ok
              ? "border-accent/30 bg-accent-muted text-accent-text"
              : "border-destructive/30 bg-destructive-muted text-destructive",
          )}
        >
          {testResult.ok ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <XCircle className="h-3.5 w-3.5 shrink-0" />
          )}
          <span>{testResult.message}</span>
        </div>
      )}
    </>
  );
}

interface SttSettingsSectionProps {
  status: ByokStatus | null;
  onStatusChange: (status: ByokStatus) => void;
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
}

export function SttSettingsSection({
  status,
  onStatusChange,
  onError,
  onInfo,
}: SttSettingsSectionProps) {
  const { pauseTimingPreset, setPauseTimingPreset } = usePauseTimingPreset();
  const [providerTab, setProviderTab] = useState<SttProvider>("openai");
  const [useLlmKey, setUseLlmKey] = useState(true);
  const [oaiSttBase, setOaiSttBase] = useState(OAI_DEFAULT_BASE);
  const [oaiSttToken, setOaiSttToken] = useState("");
  const [oaiModelSelect, setOaiModelSelect] = useState(OAI_STT_DEFAULT_MODEL);
  const [oaiModelCustom, setOaiModelCustom] = useState("");
  const [oaiLanguage, setOaiLanguage] = useState("");

  const [dgBase, setDgBase] = useState(DG_DEFAULT_BASE);
  const [dgToken, setDgToken] = useState("");
  const [dgModelSelect, setDgModelSelect] = useState(DG_DEFAULT_MODEL);
  const [dgModelCustom, setDgModelCustom] = useState("");
  const [dgLanguage, setDgLanguage] = useState(DG_DEFAULT_LANGUAGE);
  const [manualVocabulary, setManualVocabulary] = useState<string[]>([]);
  const [pendingVocabInput, setPendingVocabInput] = useState("");
  const [autoExtractVocabulary, setAutoExtractVocabulary] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<SttTestResult | null>(null);
  const [switchingProvider, setSwitchingProvider] =
    useState<SttProvider | null>(null);
  const [confirmRemoveOpenAi, setConfirmRemoveOpenAi] = useState(false);
  const [confirmRemoveDeepgram, setConfirmRemoveDeepgram] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<SttFieldErrors>({});
  const hasInitializedTabRef = useRef(false);
  const interviewCtx = useOptionalInterviewContext();
  const hasInterviewCtx = Boolean(interviewCtx);
  const interviewCompany = interviewCtx?.company ?? null;
  const interviewNotes = interviewCtx?.interviewNotes ?? null;
  const interviewJobDescription = interviewCtx?.jobDescription ?? null;
  const interviewResumeText = interviewCtx?.resumeText ?? null;
  const interviewProfileName = interviewCtx?.profileName ?? null;

  const activeProfileForVocab = useMemo(
    () =>
      hasInterviewCtx
        ? {
            company: interviewCompany,
            interviewNotes,
            jobDescription: interviewJobDescription,
            resumeText: interviewResumeText,
          }
        : null,
    [
      hasInterviewCtx,
      interviewCompany,
      interviewNotes,
      interviewJobDescription,
      interviewResumeText,
    ],
  );

  const activeProfileLabel = useMemo(() => {
    if (!hasInterviewCtx) return null;
    const name = interviewProfileName?.trim();
    if (name && name !== "Default Profile" && name !== "Untitled Profile") {
      return name;
    }
    const company = interviewCompany?.trim();
    if (company) return company;
    return name || null;
  }, [hasInterviewCtx, interviewProfileName, interviewCompany]);

  const autoExtractedTerms = useMemo(
    () => extractProfileVocabulary(activeProfileForVocab),
    [activeProfileForVocab],
  );

  const resolvedEffectiveVocabulary = useMemo(
    () =>
      resolveSttVocabulary({
        customVocabulary: manualVocabulary,
        autoExtractVocabulary,
        profile: activeProfileForVocab,
      }),
    [manualVocabulary, autoExtractVocabulary, activeProfileForVocab],
  );

  const parseAndMergeManualTerms = (
    current: string[],
    raw: string,
  ): string[] => {
    const parts = raw
      .split(/[,\n\r]+/)
      .map((part) => sanitizeVocabularyTerm(part, { allowStopWords: true }))
      .filter((term): term is string => Boolean(term));
    if (parts.length === 0) return current;
    return normalizeCustomVocabulary([...current, ...parts]).slice(
      0,
      MAX_STT_VOCABULARY_TERMS,
    );
  };

  const handleCommitManualTerms = (raw: string) => {
    setManualVocabulary((prev) => parseAndMergeManualTerms(prev, raw));
    setPendingVocabInput("");
  };

  const handleRemoveManualTerm = (termToRemove: string) => {
    const lower = termToRemove.toLowerCase();
    setManualVocabulary((prev) =>
      prev.filter((item) => item.toLowerCase() !== lower),
    );
  };

  const getFlushedManualVocabulary = (): string[] => {
    if (!pendingVocabInput.trim()) return manualVocabulary;
    const flushed = parseAndMergeManualTerms(
      manualVocabulary,
      pendingVocabInput,
    );
    setManualVocabulary(flushed);
    setPendingVocabInput("");
    return flushed;
  };

  const clearFieldError = (field: SttFieldErrorKey) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const hasActiveDeepgram = Boolean(
    status?.sttProvider === "deepgram" && status.deepgram,
  );
  const hasActiveOpenAiStt = Boolean(
    status?.sttProvider === "openai" &&
      status.openaiStt?.effectiveKeyConfigured,
  );
  const hasActiveSttProvider = hasActiveDeepgram || hasActiveOpenAiStt;
  const isOpenAiConfigured = Boolean(status?.openaiStt?.effectiveKeyConfigured);
  const isDeepgramConfigured = Boolean(status?.deepgram);

  useEffect(() => {
    if (!status) return;
    if (!hasInitializedTabRef.current) {
      hasInitializedTabRef.current = true;
      setProviderTab(status.sttProvider || "openai");
    }

    if (status.openaiStt) {
      setUseLlmKey(status.openaiStt.useLlmKey);
      if (!status.openaiStt.useLlmKey && status.openaiStt.baseUrl) {
        setOaiSttBase(status.openaiStt.baseUrl);
      } else if (status.openaiStt.useLlmKey) {
        setOaiSttBase(OAI_DEFAULT_BASE);
      }
      if (status.openaiStt.model) {
        const known = OAI_STT_MODEL_OPTIONS.find(
          (o) => o.value === status.openaiStt?.model,
        );
        if (known && known.value !== "__custom__") {
          setOaiModelSelect(status.openaiStt.model);
          setOaiModelCustom("");
        } else {
          setOaiModelSelect("__custom__");
          setOaiModelCustom(status.openaiStt.model);
        }
      }
      setOaiLanguage(status.openaiStt.language || "");
    } else {
      setUseLlmKey(true);
      setOaiSttBase(OAI_DEFAULT_BASE);
      setOaiModelSelect(OAI_STT_DEFAULT_MODEL);
      setOaiModelCustom("");
      setOaiLanguage("");
    }

    if (status.deepgram) {
      if (status.deepgram.baseUrl) setDgBase(status.deepgram.baseUrl);
      if (status.deepgram.model) {
        const known = DG_MODEL_OPTIONS.find(
          (o) => o.value === status.deepgram?.model,
        );
        if (known && known.value !== "__custom__") {
          setDgModelSelect(status.deepgram.model);
          setDgModelCustom("");
        } else {
          setDgModelSelect("__custom__");
          setDgModelCustom(status.deepgram.model);
        }
      }
      setDgLanguage(status.deepgram.language?.trim() || DG_DEFAULT_LANGUAGE);
    } else {
      setDgBase(DG_DEFAULT_BASE);
      setDgModelSelect(DG_DEFAULT_MODEL);
      setDgModelCustom("");
      setDgLanguage(DG_DEFAULT_LANGUAGE);
    }

    setManualVocabulary(normalizeCustomVocabulary(status.customVocabulary));
    setAutoExtractVocabulary(status.autoExtractVocabulary !== false);
  }, [status]);

  const hasSavedSeparateSttKey = Boolean(
    status?.openaiStt &&
      !status.openaiStt.useLlmKey &&
      status.openaiStt.tokenLast4,
  );

  const resolvedOaiModel = () =>
    oaiModelSelect === "__custom__"
      ? oaiModelCustom.trim() || OAI_STT_DEFAULT_MODEL
      : oaiModelSelect.trim() || OAI_STT_DEFAULT_MODEL;

  const resolvedDgModel = () =>
    dgModelSelect === "__custom__"
      ? dgModelCustom.trim() || undefined
      : dgModelSelect.trim() || undefined;

  const handleSaveOpenAiStt = async () => {
    onError(null);
    onInfo(null);
    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next.oaiModelCustom;
      delete next.oaiSttKey;
      delete next.oaiSttBase;
      return next;
    });

    const nextErrors: SttFieldErrors = {};
    if (oaiModelSelect === "__custom__" && !oaiModelCustom.trim()) {
      nextErrors.oaiModelCustom =
        "Enter a custom OpenAI Speech-to-Text model name (or choose a preset).";
    }
    const cleanedSttToken = sanitizeApiKey(oaiSttToken);
    if (!useLlmKey && !hasSavedSeparateSttKey && !cleanedSttToken) {
      nextErrors.oaiSttKey =
        "Enter an OpenAI Speech-to-Text API key or enable reusing your AI Provider key.";
    }
    if (!useLlmKey && !oaiSttBase.trim()) {
      nextErrors.oaiSttBase = "Enter a valid OpenAI Speech-to-Text Base URL.";
    }

    const firstError =
      nextErrors.oaiModelCustom ??
      nextErrors.oaiSttKey ??
      nextErrors.oaiSttBase;
    if (firstError) {
      setFieldErrors((prev) => ({ ...prev, ...nextErrors }));
      onError(firstError);
      return;
    }

    setSaving(true);
    setConfirmRemoveOpenAi(false);
    try {
      const nextCustomVocabulary = getFlushedManualVocabulary();
      const shouldActivate =
        !hasActiveSttProvider || status?.sttProvider === "openai";
      const res = await setByok({
        ...(shouldActivate ? { sttProvider: "openai" as const } : {}),
        openaiStt: {
          useLlmKey,
          token: useLlmKey ? undefined : cleanedSttToken,
          baseUrl: useLlmKey
            ? undefined
            : oaiSttBase.trim() || OAI_DEFAULT_BASE,
          model: resolvedOaiModel(),
          language: oaiLanguage.trim() || undefined,
        },
        customVocabulary: nextCustomVocabulary,
        autoExtractVocabulary,
      });
      if (!res.ok) {
        onError(res.error);
      } else {
        trackAnalyticsEvent("byok_key_saved", {
          category: "stt",
          provider: "openai",
          model: resolvedOaiModel(),
          use_llm_key: useLlmKey,
        });
        onInfo(
          useLlmKey && !res.status.openai
            ? "OpenAI Speech-to-Text saved. Save an AI Provider key to complete setup."
            : "OpenAI Speech-to-Text saved locally.",
        );
        setOaiSttToken("");
        onStatusChange(res.status);
      }
    } catch (err) {
      onError(scrubSecrets(err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  const handleTestOpenAiStt = () =>
    runSttConnectionTest({
      provider: "openai",
      baseUrl: useLlmKey
        ? status?.openai?.baseUrl || OAI_DEFAULT_BASE
        : oaiSttBase.trim() || OAI_DEFAULT_BASE,
      resolveToken: (runtime) => {
        const cleanedInput = sanitizeApiKey(oaiSttToken);
        if (useLlmKey) {
          return window.electronAPI?.byok?.testStt
            ? status?.openai
              ? ELECTRON_STORED_TOKEN
              : ""
            : runtime.openai?.token || "";
        }
        return (
          cleanedInput ||
          (window.electronAPI?.byok?.testStt && hasSavedSeparateSttKey
            ? ELECTRON_STORED_TOKEN
            : runtime.openaiStt?.token || "")
        );
      },
      missingKeyMessage: useLlmKey
        ? "Save an AI Provider key first, or enter a separate OpenAI STT key."
        : "Enter or save an OpenAI STT API key before testing.",
      model: resolvedOaiModel(),
      useLlmKey,
      onError,
      onInfo,
      setTestResult,
      setTesting,
    });

  const handleTestDeepgram = () =>
    runSttConnectionTest({
      provider: "deepgram",
      baseUrl: dgBase.trim() || DG_DEFAULT_BASE,
      resolveToken: (runtime) => {
        const cleanedInput = sanitizeApiKey(dgToken);
        return (
          cleanedInput ||
          (window.electronAPI?.byok?.testStt && status?.deepgram
            ? ELECTRON_STORED_TOKEN
            : runtime.deepgram?.token || "")
        );
      },
      missingKeyMessage: "Enter or save a Deepgram API key before testing.",
      model: resolvedDgModel(),
      analyticsModelFallback: DG_DEFAULT_MODEL,
      onError,
      onInfo,
      setTestResult,
      setTesting,
    });

  const handleRemoveOpenAiStt = async () => {
    onError(null);
    onInfo(null);
    setConfirmRemoveOpenAi(false);
    const res = await setByok({ openaiStt: null });
    if (!res.ok) onError(res.error);
    else {
      onInfo("Separate OpenAI Speech-to-Text configuration removed.");
      onStatusChange(res.status);
    }
  };

  const handleSaveDeepgram = async () => {
    onError(null);
    onInfo(null);
    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next.dgKey;
      delete next.dgModelCustom;
      delete next.dgBase;
      return next;
    });

    const nextErrors: SttFieldErrors = {};
    const cleanedDgToken = sanitizeApiKey(dgToken);
    if (!status?.deepgram && !cleanedDgToken) {
      nextErrors.dgKey = "Enter your Deepgram API key.";
    }
    if (dgModelSelect === "__custom__" && !dgModelCustom.trim()) {
      nextErrors.dgModelCustom =
        "Enter a custom Deepgram model name (or choose a preset).";
    }
    if (!dgBase.trim()) {
      nextErrors.dgBase = "Enter a Deepgram Base URL.";
    }

    const firstError =
      nextErrors.dgKey ?? nextErrors.dgModelCustom ?? nextErrors.dgBase;
    if (firstError) {
      setFieldErrors((prev) => ({ ...prev, ...nextErrors }));
      onError(firstError);
      return;
    }

    setSaving(true);
    setConfirmRemoveDeepgram(false);
    try {
      const nextCustomVocabulary = getFlushedManualVocabulary();
      const shouldActivate =
        !hasActiveSttProvider || status?.sttProvider === "deepgram";
      const res = await setByok({
        ...(shouldActivate ? { sttProvider: "deepgram" as const } : {}),
        deepgram: {
          token: cleanedDgToken,
          baseUrl: dgBase.trim(),
          model: resolvedDgModel(),
          language: dgLanguage.trim() || DG_DEFAULT_LANGUAGE,
        },
        customVocabulary: nextCustomVocabulary,
        autoExtractVocabulary,
      });
      if (!res.ok) {
        onError(res.error);
      } else {
        trackAnalyticsEvent("byok_key_saved", {
          category: "stt",
          provider: "deepgram",
          model: resolvedDgModel() ?? DG_DEFAULT_MODEL,
        });
        onInfo("Deepgram Speech-to-Text saved locally.");
        setDgToken("");
        onStatusChange(res.status);
      }
    } catch (err) {
      onError(scrubSecrets(err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  const handleSetActiveStt = async (provider: SttProvider) => {
    onError(null);
    onInfo(null);
    setConfirmRemoveOpenAi(false);
    setConfirmRemoveDeepgram(false);
    setSwitchingProvider(provider);
    try {
      const res = await setByok({ sttProvider: provider });
      if (!res.ok) {
        onError(res.error);
      } else {
        onInfo(
          provider === "deepgram"
            ? "Active Speech-to-Text provider switched to Deepgram."
            : "Active Speech-to-Text provider switched to OpenAI / Compatible.",
        );
        onStatusChange(res.status);
      }
    } catch (err) {
      onError(scrubSecrets(err instanceof Error ? err.message : String(err)));
    } finally {
      setSwitchingProvider(null);
    }
  };

  const handleRemoveDeepgram = async () => {
    onError(null);
    onInfo(null);
    setConfirmRemoveDeepgram(false);
    const res = await setByok({ deepgram: null });
    if (!res.ok) onError(res.error);
    else {
      onInfo("Deepgram settings removed.");
      onStatusChange(res.status);
    }
  };

  return (
    <section className="w-full">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-text-primary">
            Speech-to-Text
          </h2>
          <p className="mt-0.5 text-xs text-text-secondary">
            Streams system audio and mic dictation directly from your device.
          </p>
        </div>
        {status?.sttProvider === "deepgram" && status.deepgram ? (
          <span className="eco-pill">
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
            Deepgram · {status.deepgram.model || DG_DEFAULT_MODEL} · ••••
            {status.deepgram.tokenLast4}
          </span>
        ) : status?.sttProvider === "openai" &&
          status.openaiStt?.effectiveKeyConfigured ? (
          <span className="eco-pill">
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
            {status.openaiStt.model}
            {status.openaiStt.useLlmKey
              ? " · AI Provider key"
              : status.openaiStt.tokenLast4
                ? ` · ••••${status.openaiStt.tokenLast4}`
                : ""}
          </span>
        ) : (
          <span className="eco-pill eco-pill--amber">Not configured</span>
        )}
      </header>

      <div className="mb-5 rounded-lg border border-border-default bg-surface-inset/70 p-3.5">
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-text-primary">
              Pause Timing
            </h3>
            <p className="mt-0.5 text-[11px] text-text-secondary">
              Controls how long Auto-Answer waits during pauses before
              answering. Applies to both OpenAI Realtime and Deepgram.
            </p>
          </div>
        </div>
        <div
          role="radiogroup"
          aria-label="Pause timing"
          className="grid grid-cols-1 gap-2 sm:grid-cols-3"
        >
          {PAUSE_TIMING_PRESETS.map((preset) => {
            const isSelected = preset.id === pauseTimingPreset;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => setPauseTimingPreset(preset.id)}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-md border px-3 py-2 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isSelected
                    ? "border-accent/40 bg-accent-muted text-accent-text"
                    : "border-border-default bg-surface-elevated/80 text-text-primary hover:bg-surface-overlay",
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span
                    className={cn(
                      "text-xs font-semibold",
                      isSelected ? "text-accent-text" : "text-text-primary",
                    )}
                  >
                    {preset.label}
                  </span>
                  <span
                    className={cn(
                      "font-mono text-[10px]",
                      isSelected ? "text-accent-text/90" : "text-text-tertiary",
                    )}
                  >
                    {preset.pauseHint}
                  </span>
                </div>
                <span className="text-[11px] text-text-secondary">
                  {preset.description}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <Tabs
        value={providerTab}
        onValueChange={(next) => {
          setProviderTab(next as SttProvider);
          setConfirmRemoveOpenAi(false);
          setConfirmRemoveDeepgram(false);
          setFieldErrors({});
        }}
        idPrefix="stt-provider"
        className="space-y-5"
      >
        <TabsList
          aria-label="Speech-to-Text provider"
          className="grid grid-cols-2 gap-1 rounded-lg border border-border-default bg-surface-inset p-1"
        >
          {(
            [
              { id: "openai", label: "OpenAI / Compatible" },
              { id: "deepgram", label: "Deepgram" },
            ] as const
          ).map((item) => {
            const isTabActive =
              item.id === "deepgram" ? hasActiveDeepgram : hasActiveOpenAiStt;
            return (
              <TabsTrigger
                key={item.id}
                value={item.id}
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                  providerTab === item.id
                    ? "border border-border-default bg-surface-elevated text-text-primary"
                    : "text-text-tertiary hover:text-text-secondary",
                )}
              >
                <span>{item.label}</span>
                {isTabActive && (
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] font-medium text-accent-text">
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-accent"
                      aria-hidden="true"
                    />
                    <span>Active</span>
                  </span>
                )}
              </TabsTrigger>
            );
          })}
        </TabsList>

        <div>
          <TabsContent value="openai" forceMount>
            {providerTab === "openai" && (
              <form
                noValidate
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSaveOpenAiStt();
                }}
              >
                <label
                  htmlFor="oai-stt-reuse-llm"
                  className="flex items-start gap-2.5 rounded-md border border-border-default bg-surface-elevated px-3 py-2.5 text-xs cursor-pointer"
                >
                  <input
                    id="oai-stt-reuse-llm"
                    name="useLlmKey"
                    type="checkbox"
                    checked={useLlmKey}
                    onChange={(e) => {
                      setUseLlmKey(e.target.checked);
                      if (e.target.checked) {
                        clearFieldError("oaiSttBase");
                        clearFieldError("oaiSttKey");
                      }
                    }}
                    className="mt-0.5 h-3.5 w-3.5 rounded border-border-strong accent-accent cursor-pointer"
                  />
                  <span className="space-y-0.5">
                    <span className="block font-medium text-text-primary">
                      Use same OpenAI API key &amp; Base URL as AI Provider
                    </span>
                    <span className="block text-[11px] text-text-tertiary">
                      {status?.openai
                        ? `Currently linked to ${status.openai.host} (••••${status.openai.tokenLast4}).`
                        : "Configure your AI Provider key to share it automatically."}
                    </span>
                  </span>
                </label>

                {!useLlmKey && (
                  <div className="space-y-3 rounded-md border border-border-subtle bg-surface-inset p-3.5">
                    <FormField
                      id="oai-stt-base"
                      label="OpenAI Speech-to-Text Base URL"
                      error={fieldErrors.oaiSttBase}
                    >
                      {(fieldProps) => (
                        <Input
                          {...fieldProps}
                          value={oaiSttBase}
                          onChange={(e) => {
                            setOaiSttBase(e.target.value);
                            clearFieldError("oaiSttBase");
                          }}
                          placeholder={OAI_DEFAULT_BASE}
                        />
                      )}
                    </FormField>
                    <FormField
                      id="oai-stt-key"
                      label="OpenAI Speech-to-Text API Key"
                      error={fieldErrors.oaiSttKey}
                    >
                      {(fieldProps) => (
                        <Input
                          {...fieldProps}
                          type="password"
                          value={oaiSttToken}
                          onChange={(e) => {
                            setOaiSttToken(e.target.value);
                            clearFieldError("oaiSttKey");
                          }}
                          placeholder={
                            hasSavedSeparateSttKey
                              ? `Saved (••••${status?.openaiStt?.tokenLast4}) — leave blank to keep`
                              : "sk-..."
                          }
                          autoComplete="off"
                          spellCheck={false}
                        />
                      )}
                    </FormField>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <FormField id="oai-stt-model" label="Speech-to-Text Model">
                      {(fieldProps) => (
                        <select
                          {...fieldProps}
                          value={oaiModelSelect}
                          onChange={(e) => {
                            setOaiModelSelect(e.target.value);
                            if (e.target.value !== "__custom__") {
                              clearFieldError("oaiModelCustom");
                            }
                          }}
                          className="flex h-9 w-full rounded-md border border-border-default bg-surface-elevated px-3 text-[13px] text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {OAI_STT_MODEL_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </FormField>
                    {oaiModelSelect === "__custom__" && (
                      <FormField
                        id="oai-stt-model-custom"
                        label="Custom OpenAI Speech-to-Text model name"
                        hideLabel
                        error={fieldErrors.oaiModelCustom}
                        className="space-y-1"
                      >
                        {(fieldProps) => (
                          <Input
                            {...fieldProps}
                            name="oaiModelCustom"
                            value={oaiModelCustom}
                            onChange={(e) => {
                              setOaiModelCustom(e.target.value);
                              clearFieldError("oaiModelCustom");
                            }}
                            placeholder="e.g. whisper-large-v3-turbo"
                          />
                        )}
                      </FormField>
                    )}
                  </div>

                  <FormField id="oai-stt-lang" label="Language (optional)">
                    {(fieldProps) => (
                      <Input
                        {...fieldProps}
                        value={oaiLanguage}
                        onChange={(e) => setOaiLanguage(e.target.value)}
                        placeholder="en (leave blank for auto)"
                      />
                    )}
                  </FormField>
                </div>

                <CustomVocabularyPanel
                  idPrefix="oai-stt"
                  autoExtractVocabulary={autoExtractVocabulary}
                  onAutoExtractChange={setAutoExtractVocabulary}
                  autoExtractedTerms={autoExtractedTerms}
                  profileLabel={activeProfileLabel}
                  manualTerms={manualVocabulary}
                  pendingInput={pendingVocabInput}
                  onPendingInputChange={setPendingVocabInput}
                  onCommitTerms={handleCommitManualTerms}
                  onRemoveTerm={handleRemoveManualTerm}
                  totalTermCount={resolvedEffectiveVocabulary.length}
                />

                <SttProviderActionBar
                  saving={saving}
                  testing={testing}
                  canSetActive={
                    isOpenAiConfigured && status?.sttProvider !== "openai"
                  }
                  isSwitching={switchingProvider === "openai"}
                  canRemove={Boolean(
                    status?.openaiStt && !status.openaiStt.useLlmKey,
                  )}
                  confirmingRemove={confirmRemoveOpenAi}
                  removeLabel="Remove separate key"
                  testResult={testResult}
                  onTest={() => void handleTestOpenAiStt()}
                  onSetActive={() => void handleSetActiveStt("openai")}
                  onStartRemove={() => setConfirmRemoveOpenAi(true)}
                  onConfirmRemove={() => void handleRemoveOpenAiStt()}
                  onCancelRemove={() => setConfirmRemoveOpenAi(false)}
                />
              </form>
            )}
          </TabsContent>

          <TabsContent value="deepgram" forceMount>
            {providerTab === "deepgram" && (
              <form
                noValidate
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSaveDeepgram();
                }}
              >
                <FormField
                  id="dg-base"
                  label="Base URL"
                  error={fieldErrors.dgBase}
                >
                  {(fieldProps) => (
                    <Input
                      {...fieldProps}
                      name="dgBase"
                      value={dgBase}
                      onChange={(e) => {
                        setDgBase(e.target.value);
                        clearFieldError("dgBase");
                      }}
                      placeholder={DG_DEFAULT_BASE}
                    />
                  )}
                </FormField>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <FormField id="dg-model" label="Model">
                      {(fieldProps) => (
                        <select
                          {...fieldProps}
                          name="dgModel"
                          value={dgModelSelect}
                          onChange={(e) => {
                            setDgModelSelect(e.target.value);
                            if (e.target.value !== "__custom__") {
                              clearFieldError("dgModelCustom");
                            }
                          }}
                          className="flex h-9 w-full rounded-md border border-border-default bg-surface-elevated px-3 text-[13px] text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {DG_MODEL_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </FormField>
                    {dgModelSelect === "__custom__" && (
                      <FormField
                        id="dg-model-custom"
                        label="Custom Deepgram model name"
                        hideLabel
                        error={fieldErrors.dgModelCustom}
                        className="space-y-1"
                      >
                        {(fieldProps) => (
                          <Input
                            {...fieldProps}
                            name="dgModelCustom"
                            value={dgModelCustom}
                            onChange={(e) => {
                              setDgModelCustom(e.target.value);
                              clearFieldError("dgModelCustom");
                            }}
                            placeholder="e.g. nova-3-medical"
                          />
                        )}
                      </FormField>
                    )}
                  </div>

                  <FormField id="dg-language" label="Language">
                    {(fieldProps) => (
                      <select
                        {...fieldProps}
                        name="dgLanguage"
                        value={dgLanguage}
                        onChange={(e) => setDgLanguage(e.target.value)}
                        className="flex h-9 w-full rounded-md border border-border-default bg-surface-elevated px-3 text-[13px] text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {DG_LANGUAGE_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                        {!DG_LANGUAGE_OPTIONS.some(
                          (o) => o.value === dgLanguage,
                        ) && <option value={dgLanguage}>{dgLanguage}</option>}
                      </select>
                    )}
                  </FormField>
                </div>

                <FormField
                  id="dg-key"
                  label="Deepgram API Key"
                  error={fieldErrors.dgKey}
                >
                  {(fieldProps) => (
                    <Input
                      {...fieldProps}
                      name="dgKey"
                      type="password"
                      value={dgToken}
                      onChange={(e) => {
                        setDgToken(e.target.value);
                        clearFieldError("dgKey");
                      }}
                      placeholder={
                        status?.deepgram
                          ? `Saved (••••${status.deepgram.tokenLast4}) — leave blank to keep`
                          : "Paste your Deepgram API key"
                      }
                      autoComplete="off"
                      spellCheck={false}
                    />
                  )}
                </FormField>

                <CustomVocabularyPanel
                  idPrefix="dg-stt"
                  autoExtractVocabulary={autoExtractVocabulary}
                  onAutoExtractChange={setAutoExtractVocabulary}
                  autoExtractedTerms={autoExtractedTerms}
                  profileLabel={activeProfileLabel}
                  manualTerms={manualVocabulary}
                  pendingInput={pendingVocabInput}
                  onPendingInputChange={setPendingVocabInput}
                  onCommitTerms={handleCommitManualTerms}
                  onRemoveTerm={handleRemoveManualTerm}
                  totalTermCount={resolvedEffectiveVocabulary.length}
                />

                <SttProviderActionBar
                  saving={saving}
                  testing={testing}
                  canSetActive={
                    isDeepgramConfigured && status?.sttProvider !== "deepgram"
                  }
                  isSwitching={switchingProvider === "deepgram"}
                  canRemove={Boolean(status?.deepgram)}
                  confirmingRemove={confirmRemoveDeepgram}
                  removeLabel="Remove"
                  testResult={testResult}
                  onTest={() => void handleTestDeepgram()}
                  onSetActive={() => void handleSetActiveStt("deepgram")}
                  onStartRemove={() => setConfirmRemoveDeepgram(true)}
                  onConfirmRemove={() => void handleRemoveDeepgram()}
                  onCancelRemove={() => setConfirmRemoveDeepgram(false)}
                />
              </form>
            )}
          </TabsContent>
        </div>
      </Tabs>
    </section>
  );
}
