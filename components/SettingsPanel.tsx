"use client";

import {
  CheckCircle2,
  Cpu,
  ExternalLink,
  FileText,
  Loader2,
  Mic,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  CURRENT_TERMS_VERSION,
  hasAcceptedCurrentTerms,
  TermsPrivacyModal,
} from "@/components/legal/TermsPrivacyModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useClientReady } from "@/hooks/useClientReady";
import {
  type ByokStatus,
  clearByok,
  getByok,
  getByokStatus,
  isByokReady,
  joinUrl,
  type ReasoningEffort,
  type SttProvider,
  setByok,
} from "@/lib/byok-local";
import { DEFAULT_PROMPTS } from "@/lib/openai-stream";
import {
  ASK_SYSTEM_PROMPT_KEY,
  COPILOT_SYSTEM_PROMPT_KEY,
  readPrompt,
  writePrompt,
} from "@/lib/prompt-storage";
import { cn } from "@/lib/utils";

const OAI_DEFAULT_BASE = "https://api.openai.com/v1";
const OAI_DEFAULT_MODEL = "gpt-4o-mini";
const OAI_DEFAULT_MAX_TOKENS = 1024;
const OAI_MODEL_CHIPS = ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "o4-mini"];

type LlmPreset = "openai" | "compatible";
type SettingsSection = "llm" | "stt" | "prompts" | "privacy";

const REASONING_OPTIONS: { value: ReasoningEffort; label: string }[] = [
  { value: "off", label: "Off (default)" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

const OAI_STT_DEFAULT_MODEL = "gpt-4o-mini-transcribe";
const OAI_STT_MODEL_OPTIONS = [
  {
    value: "gpt-4o-mini-transcribe",
    label: "gpt-4o-mini-transcribe (fast, default)",
  },
  { value: "gpt-4o-transcribe", label: "gpt-4o-transcribe (highest accuracy)" },
  { value: "whisper-1", label: "whisper-1 (legacy / compatible)" },
  { value: "__custom__", label: "Custom…" },
];

const DG_DEFAULT_BASE = "https://api.deepgram.com";
const DG_DEFAULT_MODEL = "nova-3";
const DG_MODEL_OPTIONS = [
  { value: "nova-3", label: "Nova-3 (latest, multilingual)" },
  { value: "nova-2", label: "Nova-2" },
  { value: "nova-3-general", label: "Nova-3 General" },
  { value: "nova-2-meeting", label: "Nova-2 Meeting" },
  { value: "__custom__", label: "Custom…" },
];

function scrubInlineSecrets(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***")
    .replace(/gsk_[A-Za-z0-9_-]{8,}/g, "gsk-***")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***")
    .replace(/Token\s+[A-Za-z0-9._-]+/gi, "Token ***");
}

function safeHostLabel(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

export default function SettingsPanel() {
  const ready = useClientReady();
  const [status, setStatus] = useState<ByokStatus | null>(null);
  const [isElectron, setIsElectron] = useState(false);
  const [activeSection, setActiveSection] = useState<SettingsSection>("llm");

  // LLM (OpenAI-compatible) form state
  const [oaiBase, setOaiBase] = useState(OAI_DEFAULT_BASE);
  const [oaiToken, setOaiToken] = useState("");
  const [oaiModel, setOaiModel] = useState(OAI_DEFAULT_MODEL);
  const [oaiMaxTokens, setOaiMaxTokens] = useState<string>(
    String(OAI_DEFAULT_MAX_TOKENS),
  );
  const [oaiReasoning, setOaiReasoning] = useState<ReasoningEffort>("off");
  const [customPresetSelected, setCustomPresetSelected] = useState(false);

  // STT provider toggle & OpenAI STT form state
  const [sttProviderTab, setSttProviderTab] = useState<SttProvider>("openai");
  const [oaiSttUseLlmKey, setOaiSttUseLlmKey] = useState(true);
  const [oaiSttBase, setOaiSttBase] = useState(OAI_DEFAULT_BASE);
  const [oaiSttToken, setOaiSttToken] = useState("");
  const [oaiSttModelSelect, setOaiSttModelSelect] = useState(
    OAI_STT_DEFAULT_MODEL,
  );
  const [oaiSttModelCustom, setOaiSttModelCustom] = useState("");
  const [oaiSttLanguage, setOaiSttLanguage] = useState("");

  // Deepgram STT form state
  const [dgBase, setDgBase] = useState(DG_DEFAULT_BASE);
  const [dgToken, setDgToken] = useState("");
  const [dgModelSelect, setDgModelSelect] = useState(DG_DEFAULT_MODEL);
  const [dgModelCustom, setDgModelCustom] = useState("");

  // System prompts (stored locally in localStorage)
  const [copilotPrompt, setCopilotPrompt] = useState("");
  const [askPrompt, setAskPrompt] = useState("");

  // UI feedback states
  const [savingOai, setSavingOai] = useState(false);
  const [testingOai, setTestingOai] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [savingStt, setSavingStt] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);

  const hydrateFromStatus = useCallback((s: ByokStatus | null) => {
    setStatus(s);
    if (!s) return;

    setSttProviderTab(s.sttProvider || "openai");

    if (s.openai) {
      if (s.openai.baseUrl) setOaiBase(s.openai.baseUrl);
      if (s.openai.modelName) setOaiModel(s.openai.modelName);
      if (typeof s.openai.maxTokens === "number") {
        setOaiMaxTokens(String(s.openai.maxTokens));
      } else {
        setOaiMaxTokens("");
      }
      setOaiReasoning(s.openai.reasoningEffort || "off");
    }

    if (s.openaiStt) {
      setOaiSttUseLlmKey(s.openaiStt.useLlmKey);
      if (!s.openaiStt.useLlmKey && s.openaiStt.baseUrl) {
        setOaiSttBase(s.openaiStt.baseUrl);
      } else if (s.openaiStt.useLlmKey) {
        setOaiSttBase(OAI_DEFAULT_BASE);
      }
      if (s.openaiStt.model) {
        const known = OAI_STT_MODEL_OPTIONS.find(
          (o) => o.value === s.openaiStt?.model,
        );
        if (known && known.value !== "__custom__") {
          setOaiSttModelSelect(s.openaiStt.model);
          setOaiSttModelCustom("");
        } else {
          setOaiSttModelSelect("__custom__");
          setOaiSttModelCustom(s.openaiStt.model);
        }
      }
      setOaiSttLanguage(s.openaiStt.language || "");
    } else {
      setOaiSttUseLlmKey(true);
      setOaiSttBase(OAI_DEFAULT_BASE);
      setOaiSttModelSelect(OAI_STT_DEFAULT_MODEL);
      setOaiSttModelCustom("");
      setOaiSttLanguage("");
    }

    if (s.deepgram) {
      if (s.deepgram.baseUrl) setDgBase(s.deepgram.baseUrl);
      if (s.deepgram.model) {
        const known = DG_MODEL_OPTIONS.find(
          (o) => o.value === s.deepgram?.model,
        );
        if (known && known.value !== "__custom__") {
          setDgModelSelect(s.deepgram.model);
          setDgModelCustom("");
        } else {
          setDgModelSelect("__custom__");
          setDgModelCustom(s.deepgram.model);
        }
      }
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsElectron(!!window.electronAPI);
    setTermsAccepted(hasAcceptedCurrentTerms());
    setCopilotPrompt(readPrompt(COPILOT_SYSTEM_PROMPT_KEY));
    setAskPrompt(readPrompt(ASK_SYSTEM_PROMPT_KEY));

    void getByokStatus().then(hydrateFromStatus);

    const onUpdated = () => {
      void getByokStatus().then(hydrateFromStatus);
    };
    window.addEventListener("byok:updated", onUpdated);
    return () => window.removeEventListener("byok:updated", onUpdated);
  }, [hydrateFromStatus]);

  const refresh = async () => {
    const s = await getByokStatus();
    hydrateFromStatus(s);
  };

  const resolvedOaiSttModel = (): string => {
    if (oaiSttModelSelect === "__custom__") {
      return oaiSttModelCustom.trim() || OAI_STT_DEFAULT_MODEL;
    }
    return oaiSttModelSelect.trim() || OAI_STT_DEFAULT_MODEL;
  };

  const resolvedDgModel = (): string | undefined => {
    if (dgModelSelect === "__custom__") {
      const v = dgModelCustom.trim();
      return v || undefined;
    }
    return dgModelSelect.trim() || undefined;
  };

  const saveOpenAI = async () => {
    setError(null);
    setInfo(null);
    setTestResult(null);

    if (!status?.openai && !oaiToken.trim()) {
      setError("Enter your OpenAI-compatible API key.");
      return;
    }
    if (!oaiBase.trim()) {
      setError("Enter a valid LLM Base URL.");
      return;
    }
    if (!oaiModel.trim()) {
      setError("Enter an LLM model name.");
      return;
    }

    let maxTokens: number | undefined;
    const trimmedMax = oaiMaxTokens.trim();
    if (trimmedMax) {
      const n = Number(trimmedMax);
      if (!Number.isFinite(n) || n <= 0) {
        setError("Max tokens must be a positive number.");
        return;
      }
      maxTokens = Math.floor(n);
    }

    setSavingOai(true);
    try {
      const res = await setByok({
        openai: {
          token: oaiToken.trim(),
          baseUrl: oaiBase.trim(),
          modelName: oaiModel.trim(),
          maxTokens,
          reasoningEffort: oaiReasoning,
        },
      });
      if (!res.ok) {
        setError(res.error);
      } else {
        setInfo("AI provider saved locally.");
        setOaiToken("");
        hydrateFromStatus(res.status);
      }
    } catch (err) {
      setError(
        scrubInlineSecrets(err instanceof Error ? err.message : String(err)),
      );
    } finally {
      setSavingOai(false);
    }
  };

  const testOpenAI = async () => {
    setError(null);
    setInfo(null);
    setTestResult(null);

    const baseUrl = oaiBase.trim() || OAI_DEFAULT_BASE;
    const model = oaiModel.trim() || OAI_DEFAULT_MODEL;
    if (!model) {
      setTestResult({ ok: false, message: "Enter a model name first." });
      return;
    }

    setTestingOai(true);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const runtime = await getByok();
      const token = oaiToken.trim() || runtime.openai?.token || "";
      if (!token) {
        setTestResult({
          ok: false,
          message: "Enter or save an LLM API key before testing.",
        });
        return;
      }

      if (window.electronAPI?.byok?.testLlm) {
        const res = await window.electronAPI.byok.testLlm({
          baseUrl,
          apiKey: token,
          model,
        });
        setTestResult({
          ok: res.ok,
          message: res.ok
            ? `Connected · ${typeof res.latencyMs === "number" ? `${res.latencyMs}ms` : safeHostLabel(baseUrl)}`
            : scrubInlineSecrets(res.message),
        });
        return;
      }

      const url = joinUrl(baseUrl, "/chat/completions");
      const started = performance.now();

      const doPost = (includeMaxTokens: boolean) =>
        fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "Reply with OK." }],
            ...(includeMaxTokens ? { max_completion_tokens: 16 } : {}),
            ...(oaiReasoning !== "off"
              ? { reasoning_effort: oaiReasoning }
              : {}),
            stream: false,
          }),
          signal: controller.signal,
        });

      let res = await doPost(true);
      if (res.status === 400) {
        const errBody = await res.text().catch(() => "");
        if (errBody.toLowerCase().includes("max_completion_tokens")) {
          res = await doPost(false);
        } else {
          setTestResult({
            ok: false,
            message: scrubInlineSecrets(
              `HTTP ${res.status} ${res.statusText}: ${errBody.slice(0, 180)}`,
            ),
          });
          return;
        }
      }

      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        setTestResult({
          ok: false,
          message: scrubInlineSecrets(
            `HTTP ${res.status} ${res.statusText}${errBody ? `: ${errBody.slice(0, 180)}` : ""}`,
          ),
        });
        return;
      }

      const elapsedMs = Math.round(performance.now() - started);
      setTestResult({
        ok: true,
        message: `Connected · ${elapsedMs}ms`,
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "AbortError"
          ? "Request timed out after 15s."
          : err instanceof Error
            ? err.message
            : String(err);
      setTestResult({ ok: false, message: scrubInlineSecrets(msg) });
    } finally {
      window.clearTimeout(timeout);
      setTestingOai(false);
    }
  };

  const removeOpenAI = async () => {
    setError(null);
    setInfo(null);
    setTestResult(null);
    const res = await setByok({ openai: null });
    if (!res.ok) setError(res.error);
    else {
      setInfo("AI provider removed.");
      hydrateFromStatus(res.status);
    }
  };

  const saveOpenAIStt = async () => {
    setError(null);
    setInfo(null);

    if (oaiSttModelSelect === "__custom__" && !oaiSttModelCustom.trim()) {
      setError("Enter a custom OpenAI STT model name (or choose a preset).");
      return;
    }

    const hasSavedSeparateSttKey = Boolean(
      status?.openaiStt &&
        !status.openaiStt.useLlmKey &&
        status.openaiStt.tokenLast4,
    );

    if (!oaiSttUseLlmKey && !hasSavedSeparateSttKey && !oaiSttToken.trim()) {
      setError(
        "Enter an OpenAI Speech-to-Text API key or enable reusing your LLM key.",
      );
      return;
    }

    if (!oaiSttUseLlmKey && !oaiSttBase.trim()) {
      setError("Enter a valid OpenAI STT Base URL.");
      return;
    }

    setSavingStt(true);
    try {
      const res = await setByok({
        sttProvider: "openai",
        openaiStt: {
          useLlmKey: oaiSttUseLlmKey,
          token: oaiSttUseLlmKey ? undefined : oaiSttToken.trim(),
          baseUrl: oaiSttUseLlmKey
            ? undefined
            : oaiSttBase.trim() || OAI_DEFAULT_BASE,
          model: resolvedOaiSttModel(),
          language: oaiSttLanguage.trim() || undefined,
        },
      });
      if (!res.ok) {
        setError(res.error);
      } else {
        setInfo(
          oaiSttUseLlmKey && !res.status.openai
            ? "Speech-to-Text selected. Save an AI Provider key to complete setup."
            : "Speech-to-Text saved locally.",
        );
        setOaiSttToken("");
        hydrateFromStatus(res.status);
      }
    } catch (err) {
      setError(
        scrubInlineSecrets(err instanceof Error ? err.message : String(err)),
      );
    } finally {
      setSavingStt(false);
    }
  };

  const removeOpenAIStt = async () => {
    setError(null);
    setInfo(null);
    const res = await setByok({ openaiStt: null });
    if (!res.ok) setError(res.error);
    else {
      setInfo("Separate STT configuration removed.");
      hydrateFromStatus(res.status);
    }
  };

  const saveDeepgram = async () => {
    setError(null);
    setInfo(null);

    if (!status?.deepgram && !dgToken.trim()) {
      setError("Enter your Deepgram API key.");
      return;
    }
    if (dgModelSelect === "__custom__" && !dgModelCustom.trim()) {
      setError("Enter a custom Deepgram model name (or choose a preset).");
      return;
    }
    if (!dgBase.trim()) {
      setError("Enter a Deepgram Base URL.");
      return;
    }

    setSavingStt(true);
    try {
      const res = await setByok({
        sttProvider: "deepgram",
        deepgram: {
          token: dgToken.trim(),
          baseUrl: dgBase.trim(),
          model: resolvedDgModel(),
        },
      });
      if (!res.ok) {
        setError(res.error);
      } else {
        setInfo("Deepgram Speech-to-Text saved locally.");
        setDgToken("");
        hydrateFromStatus(res.status);
      }
    } catch (err) {
      setError(
        scrubInlineSecrets(err instanceof Error ? err.message : String(err)),
      );
    } finally {
      setSavingStt(false);
    }
  };

  const removeDeepgram = async () => {
    setError(null);
    setInfo(null);
    const res = await setByok({ deepgram: null });
    if (!res.ok) setError(res.error);
    else {
      setInfo("Deepgram settings removed.");
      hydrateFromStatus(res.status);
    }
  };

  const savePrompts = () => {
    setError(null);
    setInfo(null);
    try {
      writePrompt(COPILOT_SYSTEM_PROMPT_KEY, copilotPrompt);
      writePrompt(ASK_SYSTEM_PROMPT_KEY, askPrompt);
      setInfo("System prompts saved locally.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const wipeAll = async () => {
    setError(null);
    setInfo(null);
    setTestResult(null);
    await clearByok();
    setOaiBase(OAI_DEFAULT_BASE);
    setOaiModel(OAI_DEFAULT_MODEL);
    setOaiMaxTokens(String(OAI_DEFAULT_MAX_TOKENS));
    setOaiReasoning("off");
    setOaiToken("");
    setOaiSttUseLlmKey(true);
    setOaiSttBase(OAI_DEFAULT_BASE);
    setOaiSttToken("");
    setOaiSttModelSelect(OAI_STT_DEFAULT_MODEL);
    setOaiSttModelCustom("");
    setOaiSttLanguage("");
    setDgBase(DG_DEFAULT_BASE);
    setDgToken("");
    setDgModelSelect(DG_DEFAULT_MODEL);
    setDgModelCustom("");
    setConfirmWipe(false);
    setInfo("All local API keys cleared from disk.");
    await refresh();
  };

  if (!ready) return null;

  const byokReady = isByokReady(status);
  const llmConfigured = Boolean(status?.openai);
  const sttConfigured =
    status?.sttProvider === "deepgram"
      ? Boolean(status.deepgram)
      : Boolean(status?.openaiStt?.effectiveKeyConfigured);

  const hasSavedSeparateSttKey = Boolean(
    status?.openaiStt &&
      !status.openaiStt.useLlmKey &&
      status.openaiStt.tokenLast4,
  );

  const normalizedBase = oaiBase.trim().replace(/\/+$/, "");
  const activePreset: LlmPreset =
    customPresetSelected || normalizedBase !== OAI_DEFAULT_BASE
      ? "compatible"
      : "openai";

  const applyPreset = (preset: LlmPreset) => {
    setTestResult(null);
    if (preset === "openai") {
      setCustomPresetSelected(false);
      setOaiBase(OAI_DEFAULT_BASE);
      if (!OAI_MODEL_CHIPS.includes(oaiModel.trim())) {
        setOaiModel(OAI_DEFAULT_MODEL);
      }
    } else {
      setCustomPresetSelected(true);
      if (normalizedBase === OAI_DEFAULT_BASE) {
        setOaiBase("");
      }
    }
  };

  const navSections: Array<{
    id: SettingsSection;
    label: string;
    icon: typeof Cpu;
    statusDot?: "ready" | "missing";
  }> = [
    {
      id: "llm",
      label: "AI Provider",
      icon: Cpu,
      statusDot: llmConfigured ? "ready" : "missing",
    },
    {
      id: "stt",
      label: "Speech-to-Text",
      icon: Mic,
      statusDot: sttConfigured ? "ready" : "missing",
    },
    { id: "prompts", label: "System Prompts", icon: Sparkles },
    { id: "privacy", label: "Privacy & Data", icon: ShieldCheck },
  ];

  const selectSection = (section: SettingsSection) => {
    setActiveSection(section);
    setError(null);
    setInfo(null);
  };

  return (
    <div className="mx-auto flex h-full max-w-4xl flex-col gap-6 px-2 py-4 text-text-primary md:flex-row">
      <TermsPrivacyModal
        isOpen={termsOpen}
        onClose={() => setTermsOpen(false)}
      />

      {/* Left Settings Rail */}
      <aside
        aria-label="Settings sections"
        className="w-full shrink-0 space-y-4 md:w-[200px]"
      >
        <div className="space-y-1 px-2">
          <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-text-primary">
            Settings
          </h1>
          <p className="inline-flex items-center gap-1.5 font-mono text-[11px] text-text-secondary">
            <span
              aria-hidden
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                byokReady ? "bg-accent" : "bg-warning",
              )}
            />
            {byokReady ? "Ready" : "Setup needed"}
          </p>
        </div>

        <nav className="grid grid-cols-2 gap-1 md:grid-cols-1">
          {navSections.map((section) => {
            const Icon = section.icon;
            const selected = activeSection === section.id;
            return (
              <button
                key={section.id}
                type="button"
                onClick={() => selectSection(section.id)}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs transition-colors cursor-pointer",
                  selected
                    ? "bg-surface-active text-text-primary font-medium"
                    : "text-text-secondary hover:bg-surface-overlay hover:text-text-primary",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      selected ? "text-text-primary" : "text-text-tertiary",
                    )}
                    aria-hidden
                  />
                  <span className="truncate">{section.label}</span>
                </span>
                {section.statusDot && (
                  <span
                    aria-hidden
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      section.statusDot === "ready"
                        ? "bg-accent"
                        : "bg-warning",
                    )}
                  />
                )}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Right Focused Content Pane */}
      <div className="min-w-0 flex-1 max-w-2xl space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive-muted px-3.5 py-2.5 text-xs text-destructive"
          >
            {error}
          </div>
        )}
        {info && (
          <div
            role="status"
            className="rounded-lg border border-border-default bg-surface-elevated px-3.5 py-2.5 text-xs text-text-primary"
          >
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              {info}
            </span>
          </div>
        )}

        {activeSection === "llm" && (
          <section className="rounded-lg border border-border-default bg-surface-raised p-5">
            <header className="mb-5 flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-4">
              <div>
                <h2 className="text-[15px] font-semibold text-text-primary">
                  AI Provider
                </h2>
                <p className="mt-0.5 text-xs text-text-secondary">
                  Direct completions from your device to OpenAI or any
                  OpenAI-compatible endpoint.
                </p>
              </div>
              {status?.openai && (
                <span className="eco-pill">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                  {status.openai.modelName} · ••••{status.openai.tokenLast4}
                </span>
              )}
            </header>

            <div className="space-y-5">
              <div className="space-y-1.5">
                <Label>Provider Mode</Label>
                <div
                  role="tablist"
                  aria-label="LLM provider mode"
                  className="grid grid-cols-2 gap-1 rounded-lg border border-border-default bg-surface-inset p-1"
                >
                  {(
                    [
                      { id: "openai", label: "OpenAI" },
                      { id: "compatible", label: "OpenAI-Compatible" },
                    ] as const
                  ).map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      role="tab"
                      aria-selected={activePreset === preset.id}
                      onClick={() => applyPreset(preset.id)}
                      className={cn(
                        "rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                        activePreset === preset.id
                          ? "border border-border-default bg-surface-elevated text-text-primary"
                          : "text-text-tertiary hover:text-text-secondary",
                      )}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="oai-base">Base URL</Label>
                <Input
                  id="oai-base"
                  value={oaiBase}
                  onChange={(e) => {
                    setCustomPresetSelected(false);
                    setOaiBase(e.target.value);
                  }}
                  placeholder={
                    activePreset === "compatible"
                      ? "https://your-provider.example.com/v1"
                      : OAI_DEFAULT_BASE
                  }
                />
                <p className="text-[11px] text-text-tertiary">
                  {activePreset === "compatible" ? (
                    <>
                      Any OpenAI-format root URL or local runtime (e.g.{" "}
                      <code className="font-mono">
                        http://localhost:11434/v1
                      </code>
                      ).
                    </>
                  ) : (
                    <>
                      OpenAI API root (
                      <code className="font-mono">
                        https://api.openai.com/v1
                      </code>
                      ).
                    </>
                  )}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="oai-model">Model</Label>
                <Input
                  id="oai-model"
                  value={oaiModel}
                  onChange={(e) => setOaiModel(e.target.value)}
                  placeholder={
                    activePreset === "compatible"
                      ? "gpt-4o-mini, llama-3.3-70b-versatile, qwen2.5-coder"
                      : OAI_DEFAULT_MODEL
                  }
                />
                {activePreset === "openai" && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {OAI_MODEL_CHIPS.map((chip) => {
                      const selected = oaiModel.trim() === chip;
                      return (
                        <button
                          key={chip}
                          type="button"
                          onClick={() => setOaiModel(chip)}
                          className={cn(
                            "rounded-md border px-2 py-0.5 font-mono text-[10px] transition-colors cursor-pointer",
                            selected
                              ? "border-border-strong bg-surface-active text-text-primary"
                              : "border-border-default bg-surface-elevated text-text-secondary hover:text-text-primary",
                          )}
                        >
                          {chip}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="oai-max">Max Tokens</Label>
                  <Input
                    id="oai-max"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    value={oaiMaxTokens}
                    onChange={(e) => setOaiMaxTokens(e.target.value)}
                    placeholder={String(OAI_DEFAULT_MAX_TOKENS)}
                  />
                  <p className="text-[11px] text-text-tertiary">
                    Optional response cap. Blank uses provider default.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="oai-reasoning">Reasoning Effort</Label>
                  <select
                    id="oai-reasoning"
                    value={oaiReasoning}
                    onChange={(e) =>
                      setOaiReasoning(e.target.value as ReasoningEffort)
                    }
                    className="flex h-9 w-full rounded-md border border-border-default bg-surface-elevated px-3 text-[13px] text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {REASONING_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="oai-key">API Key</Label>
                <Input
                  id="oai-key"
                  type="password"
                  value={oaiToken}
                  onChange={(e) => setOaiToken(e.target.value)}
                  placeholder={
                    status?.openai
                      ? `Saved (••••${status.openai.tokenLast4}) — leave blank to keep`
                      : "sk-..."
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
                {status?.openai && (
                  <p className="text-[11px] text-text-tertiary">
                    Saved key:{" "}
                    <code className="font-mono">
                      ••••{status.openai.tokenLast4}
                    </code>
                    . Leave blank to keep it while updating model or URL.
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void saveOpenAI()}
                  disabled={savingOai}
                  className="bg-primary text-on-primary hover:bg-primary-pressed"
                >
                  {savingOai ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Save
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => void testOpenAI()}
                  disabled={testingOai}
                >
                  {testingOai ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Zap className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Test Connection
                </Button>

                {status?.openai && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void removeOpenAI()}
                  >
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                    Remove
                  </Button>
                )}

                {testResult && (
                  <span
                    role="status"
                    className={cn(
                      "ml-auto inline-flex items-center gap-1.5 font-mono text-[11px]",
                      testResult.ok ? "text-accent-text" : "text-destructive",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        testResult.ok ? "bg-accent" : "bg-destructive",
                      )}
                    />
                    {testResult.message}
                  </span>
                )}
              </div>
            </div>
          </section>
        )}

        {activeSection === "stt" && (
          <section className="rounded-lg border border-border-default bg-surface-raised p-5">
            <header className="mb-5 flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-4">
              <div>
                <h2 className="text-[15px] font-semibold text-text-primary">
                  Speech-to-Text
                </h2>
                <p className="mt-0.5 text-xs text-text-secondary">
                  Streams system audio and mic dictation directly from your
                  device.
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
                    ? " · LLM key"
                    : status.openaiStt.tokenLast4
                      ? ` · ••••${status.openaiStt.tokenLast4}`
                      : ""}
                </span>
              ) : (
                <span className="eco-pill eco-pill--amber">Not configured</span>
              )}
            </header>

            <div className="space-y-5">
              <div
                role="tablist"
                aria-label="Speech-to-Text provider"
                className="grid grid-cols-2 gap-1 rounded-lg border border-border-default bg-surface-inset p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={sttProviderTab === "openai"}
                  onClick={() => setSttProviderTab("openai")}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    sttProviderTab === "openai"
                      ? "border border-border-default bg-surface-elevated text-text-primary"
                      : "text-text-tertiary hover:text-text-secondary",
                  )}
                >
                  <span>OpenAI / Compatible</span>
                  {status?.sttProvider === "openai" && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-accent"
                      title="Active STT provider"
                    />
                  )}
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={sttProviderTab === "deepgram"}
                  onClick={() => setSttProviderTab("deepgram")}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    sttProviderTab === "deepgram"
                      ? "border border-border-default bg-surface-elevated text-text-primary"
                      : "text-text-tertiary hover:text-text-secondary",
                  )}
                >
                  <span>Deepgram</span>
                  {status?.sttProvider === "deepgram" && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-accent"
                      title="Active STT provider"
                    />
                  )}
                </button>
              </div>

              {sttProviderTab === "openai" ? (
                <div className="space-y-4">
                  <label className="flex items-start gap-2.5 rounded-md border border-border-default bg-surface-elevated px-3 py-2.5 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={oaiSttUseLlmKey}
                      onChange={(e) => setOaiSttUseLlmKey(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-border-strong accent-primary cursor-pointer"
                    />
                    <span className="space-y-0.5">
                      <span className="block font-medium text-text-primary">
                        Use same OpenAI API key &amp; Base URL as LLM
                      </span>
                      <span className="block text-[11px] text-text-tertiary">
                        {status?.openai
                          ? `Currently linked to ${status.openai.host} (••••${status.openai.tokenLast4}).`
                          : "Configure your AI Provider key to share it automatically."}
                      </span>
                    </span>
                  </label>

                  {!oaiSttUseLlmKey && (
                    <div className="space-y-3 rounded-md border border-border-subtle bg-surface-inset p-3.5">
                      <div className="space-y-1.5">
                        <Label htmlFor="oai-stt-base">
                          OpenAI STT Base URL
                        </Label>
                        <Input
                          id="oai-stt-base"
                          value={oaiSttBase}
                          onChange={(e) => setOaiSttBase(e.target.value)}
                          placeholder={OAI_DEFAULT_BASE}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="oai-stt-key">OpenAI STT API Key</Label>
                        <Input
                          id="oai-stt-key"
                          type="password"
                          value={oaiSttToken}
                          onChange={(e) => setOaiSttToken(e.target.value)}
                          placeholder={
                            hasSavedSeparateSttKey
                              ? `Saved (••••${status?.openaiStt?.tokenLast4}) — leave blank to keep`
                              : "sk-..."
                          }
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="oai-stt-model">STT Model</Label>
                      <select
                        id="oai-stt-model"
                        value={oaiSttModelSelect}
                        onChange={(e) => setOaiSttModelSelect(e.target.value)}
                        className="flex h-9 w-full rounded-md border border-border-default bg-surface-elevated px-3 text-[13px] text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {OAI_STT_MODEL_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      {oaiSttModelSelect === "__custom__" && (
                        <Input
                          value={oaiSttModelCustom}
                          onChange={(e) => setOaiSttModelCustom(e.target.value)}
                          placeholder="e.g. whisper-large-v3-turbo"
                          className="mt-1.5"
                        />
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="oai-stt-lang">Language (optional)</Label>
                      <Input
                        id="oai-stt-lang"
                        value={oaiSttLanguage}
                        onChange={(e) => setOaiSttLanguage(e.target.value)}
                        placeholder="en (leave blank for auto)"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void saveOpenAIStt()}
                      disabled={savingStt}
                      className="bg-primary text-on-primary hover:bg-primary-pressed"
                    >
                      {savingStt ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      Save
                    </Button>

                    {status?.openaiStt && !status.openaiStt.useLlmKey && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void removeOpenAIStt()}
                      >
                        <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                        Remove separate key
                      </Button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="dg-base">Base URL</Label>
                    <Input
                      id="dg-base"
                      value={dgBase}
                      onChange={(e) => setDgBase(e.target.value)}
                      placeholder={DG_DEFAULT_BASE}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="dg-model">Model</Label>
                    <select
                      id="dg-model"
                      value={dgModelSelect}
                      onChange={(e) => setDgModelSelect(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-border-default bg-surface-elevated px-3 text-[13px] text-text-primary focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {DG_MODEL_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    {dgModelSelect === "__custom__" && (
                      <Input
                        value={dgModelCustom}
                        onChange={(e) => setDgModelCustom(e.target.value)}
                        placeholder="e.g. nova-3-medical"
                        className="mt-1.5"
                      />
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="dg-key">Deepgram API Key</Label>
                    <Input
                      id="dg-key"
                      type="password"
                      value={dgToken}
                      onChange={(e) => setDgToken(e.target.value)}
                      placeholder={
                        status?.deepgram
                          ? `Saved (••••${status.deepgram.tokenLast4}) — leave blank to keep`
                          : "Paste your Deepgram API key"
                      }
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {status?.deepgram && (
                      <p className="text-[11px] text-text-tertiary">
                        Saved key:{" "}
                        <code className="font-mono">
                          ••••{status.deepgram.tokenLast4}
                        </code>
                        . Leave blank to keep it while updating model or URL.
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void saveDeepgram()}
                      disabled={savingStt}
                      className="bg-primary text-on-primary hover:bg-primary-pressed"
                    >
                      {savingStt ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      Save
                    </Button>
                    {status?.deepgram && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void removeDeepgram()}
                      >
                        <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {activeSection === "prompts" && (
          <section className="rounded-lg border border-border-default bg-surface-raised p-5">
            <header className="mb-5 border-b border-border-subtle pb-4">
              <h2 className="text-[15px] font-semibold text-text-primary">
                System Prompts
              </h2>
              <p className="mt-0.5 text-xs text-text-secondary">
                Custom instructions stored locally on your device. Leave blank
                to use built-in defaults.
              </p>
            </header>

            <div className="space-y-5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="copilot-prompt">Copilot System Prompt</Label>
                  <button
                    type="button"
                    onClick={() => setCopilotPrompt(DEFAULT_PROMPTS.copilot)}
                    className="inline-flex items-center gap-1 text-[11px] text-text-tertiary transition-colors hover:text-text-primary cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset to Default
                  </button>
                </div>
                <Textarea
                  id="copilot-prompt"
                  value={copilotPrompt}
                  onChange={(e) => setCopilotPrompt(e.target.value)}
                  placeholder={DEFAULT_PROMPTS.copilot}
                  className="min-h-[140px] font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="ask-prompt">
                    Ask AI System Prompt (optional)
                  </Label>
                  <button
                    type="button"
                    onClick={() => setAskPrompt("")}
                    className="inline-flex items-center gap-1 text-[11px] text-text-tertiary transition-colors hover:text-text-primary cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset to Default
                  </button>
                </div>
                <Textarea
                  id="ask-prompt"
                  value={askPrompt}
                  onChange={(e) => setAskPrompt(e.target.value)}
                  placeholder={DEFAULT_PROMPTS.ask}
                  className="min-h-[110px] font-mono text-xs"
                />
              </div>

              <div className="border-t border-border-subtle pt-4">
                <Button
                  type="button"
                  size="sm"
                  onClick={savePrompts}
                  className="bg-primary text-on-primary hover:bg-primary-pressed"
                >
                  <Save className="mr-1.5 h-3.5 w-3.5" />
                  Save Prompts
                </Button>
              </div>
            </div>
          </section>
        )}

        {activeSection === "privacy" && (
          <section className="rounded-lg border border-border-default bg-surface-raised p-5">
            <header className="mb-5 flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-4">
              <div>
                <h2 className="text-[15px] font-semibold text-text-primary">
                  Privacy &amp; Data
                </h2>
                <p className="mt-0.5 text-xs text-text-secondary">
                  Local credential protection, data policy disclosure, and
                  credential wipe controls.
                </p>
              </div>
              {termsAccepted && (
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-accent-text">
                  <CheckCircle2 className="h-3 w-3" />
                  Terms v{CURRENT_TERMS_VERSION}
                </span>
              )}
            </header>

            <div className="space-y-5">
              <div className="rounded-md border border-border-default bg-surface-elevated p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-text-primary">
                    {isElectron
                      ? "AES-256-GCM + OS Keychain Storage"
                      : "Browser Local Storage Mode"}
                  </span>
                  <span className="eco-pill">
                    <span
                      aria-hidden
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        status?.encryptionAvailable || isElectron
                          ? "bg-accent"
                          : "bg-warning",
                      )}
                    />
                    {status?.encryptionAvailable
                      ? "OS Keychain Active"
                      : isElectron
                        ? "Local File Key"
                        : "Browser Dev"}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-text-secondary">
                  {isElectron
                    ? "API keys are encrypted on your device in byok.enc using AES-256-GCM wrapped by your OS keychain where available. Keys, live audio, transcripts, screenshots, prompts, and AI/STT calls go directly from your device to OpenAI, OpenAI-compatible providers, or Deepgram — never through Worker or Admin servers."
                    : "In browser mode, API keys are stored in localStorage for development. Keys, audio, transcripts, and prompts go directly to OpenAI, OpenAI-compatible providers, or Deepgram — never through Worker or Admin servers."}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border-subtle bg-surface-elevated px-4 py-3">
                <div>
                  <p className="text-xs font-medium text-text-primary">
                    Terms &amp; Data Policy
                  </p>
                  <p className="text-[11px] text-text-tertiary">
                    Review what stays 100% local vs. platform telemetry.
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setTermsOpen(true)}
                >
                  <FileText className="mr-1.5 h-3.5 w-3.5" />
                  View Policy
                  <ExternalLink className="ml-1.5 h-3 w-3 opacity-70" />
                </Button>
              </div>

              <div className="rounded-md border border-destructive/25 bg-destructive-muted/40 p-4 space-y-3">
                <div>
                  <p className="text-xs font-semibold text-destructive">
                    Danger Zone
                  </p>
                  <p className="mt-0.5 text-[11px] text-text-secondary">
                    Permanently deletes all saved OpenAI, OpenAI-compatible, and
                    Deepgram keys from your device.
                  </p>
                </div>

                {!confirmWipe ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={() => setConfirmWipe(true)}
                  >
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                    Clear all local keys
                  </Button>
                ) : (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => void wipeAll()}
                    >
                      Confirm wipe all keys
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmWipe(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
