"use client";

import {
  CheckCircle2,
  Cpu,
  ExternalLink,
  FileText,
  KeyRound,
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

const GROQ_DEFAULT_BASE = "https://api.groq.com/openai/v1";
const GROQ_DEFAULT_MODEL = "llama-3.3-70b-versatile";
const GROQ_MODEL_CHIPS = [
  "llama-3.3-70b-versatile",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "llama-3.1-8b-instant",
  "qwen/qwen3-32b",
];

type LlmPreset = "openai" | "groq" | "custom";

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
  {
    value: "whisper-large-v3-turbo",
    label: "whisper-large-v3-turbo (Groq Free Tier)",
  },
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
        setInfo("LLM settings saved locally.");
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
            ? `Connected directly to ${safeHostLabel(baseUrl)} (${model})${
                typeof res.latencyMs === "number"
                  ? ` in ${res.latencyMs}ms`
                  : ""
              }.`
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
        message: `Connected directly to ${safeHostLabel(baseUrl)} (${model}) in ${elapsedMs}ms.`,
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
      setInfo("LLM settings removed.");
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
            ? "OpenAI Speech-to-Text selected. Save an LLM key above to complete setup."
            : "OpenAI Speech-to-Text saved locally.",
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
      setInfo("Separate OpenAI STT configuration removed.");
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
  const hasSavedSeparateSttKey = Boolean(
    status?.openaiStt &&
      !status.openaiStt.useLlmKey &&
      status.openaiStt.tokenLast4,
  );

  const normalizedBase = oaiBase.trim().replace(/\/+$/, "");
  const activePreset: LlmPreset = customPresetSelected
    ? "custom"
    : normalizedBase === GROQ_DEFAULT_BASE
      ? "groq"
      : normalizedBase === OAI_DEFAULT_BASE
        ? "openai"
        : "custom";

  const applyPreset = (preset: LlmPreset) => {
    setTestResult(null);
    if (preset === "openai") {
      setCustomPresetSelected(false);
      setOaiBase(OAI_DEFAULT_BASE);
      if (!OAI_MODEL_CHIPS.includes(oaiModel.trim())) {
        setOaiModel(OAI_DEFAULT_MODEL);
      }
    } else if (preset === "groq") {
      setCustomPresetSelected(false);
      setOaiBase(GROQ_DEFAULT_BASE);
      if (!GROQ_MODEL_CHIPS.includes(oaiModel.trim())) {
        setOaiModel(GROQ_DEFAULT_MODEL);
      }
    } else {
      setCustomPresetSelected(true);
    }
  };

  const activeModelChips =
    activePreset === "groq" ? GROQ_MODEL_CHIPS : OAI_MODEL_CHIPS;
  const isGroqBase = normalizedBase === GROQ_DEFAULT_BASE;

  return (
    <div className="mx-auto max-w-2xl space-y-5 px-4 py-6 text-text-primary">
      <TermsPrivacyModal
        isOpen={termsOpen}
        onClose={() => setTermsOpen(false)}
      />

      {/* Local-Privacy Guarantee Banner */}
      <section className="rounded-xl border border-accent/30 bg-accent-muted p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-accent-text shrink-0" />
            <h1 className="text-sm font-semibold text-text-primary">
              Local Keys &amp; Privacy Guarantee
            </h1>
          </div>
          <span
            className={cn(
              "eco-pill",
              byokReady ? "eco-pill--green" : "eco-pill--amber",
            )}
          >
            {byokReady ? "BYOK Ready" : "Setup Required"}
          </span>
        </div>
        <p className="text-xs leading-relaxed text-text-secondary">
          {isElectron ? (
            <>
              API keys are encrypted on your device using{" "}
              <strong className="text-text-primary">AES-256-GCM</strong> (stored
              locally in{" "}
              <code className="font-mono text-[11px] text-text-primary">
                byok.enc
              </code>
              ). Your keys, live audio, transcripts, screenshots, prompts, and
              AI/STT calls{" "}
              <strong className="text-text-primary">
                go directly from your device to OpenAI, Groq, or Deepgram
              </strong>{" "}
              — never through Worker or Admin servers.
            </>
          ) : (
            <>
              Browser mode: API keys are stored in this browser&apos;s{" "}
              <code className="font-mono text-[11px] text-text-primary">
                localStorage
              </code>{" "}
              for development. Keys, audio, transcripts, and prompts{" "}
              <strong className="text-text-primary">
                go directly to OpenAI, Groq, or Deepgram
              </strong>{" "}
              — never through Worker or Admin servers. Use the desktop app for
              AES-256-GCM disk encryption.
            </>
          )}
        </p>
      </section>

      {/* Free $0 Setup Helper */}
      <section className="surface-panel p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
            <Sparkles className="h-3.5 w-3.5 text-accent-text shrink-0" />
            Try Free ($0 Setup): Groq + Deepgram
          </h2>
          <button
            type="button"
            onClick={() => applyPreset("groq")}
            className="rounded border border-accent/30 bg-accent-muted px-2 py-0.5 text-[10px] font-medium text-accent-text hover:bg-accent/20 transition-colors cursor-pointer"
          >
            Use Groq preset
          </button>
        </div>
        <ol className="list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-text-secondary">
          <li>
            Get a free LLM key from{" "}
            <a
              href="https://console.groq.com/keys"
              target="_blank"
              rel="noreferrer"
              className="text-accent-text underline underline-offset-2 hover:opacity-90"
            >
              console.groq.com/keys
            </a>
            , choose{" "}
            <strong className="text-text-primary">Groq · Free Tier</strong>{" "}
            below, and save.
          </li>
          <li>
            For live speech-to-text, either claim Deepgram&apos;s{" "}
            <strong className="text-text-primary">$200 free credit</strong> at{" "}
            <a
              href="https://console.deepgram.com"
              target="_blank"
              rel="noreferrer"
              className="text-accent-text underline underline-offset-2 hover:opacity-90"
            >
              console.deepgram.com
            </a>{" "}
            (<code className="font-mono text-[10px]">nova-3</code>) for instant
            streaming, or select{" "}
            <strong className="text-text-primary">OpenAI Speech-to-Text</strong>{" "}
            with <strong className="text-text-primary">Reuse LLM key</strong>{" "}
            (auto-selects{" "}
            <code className="font-mono text-[10px]">
              whisper-large-v3-turbo
            </code>{" "}
            on Groq).
          </li>
        </ol>
      </section>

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
          className="rounded-lg border border-accent/30 bg-accent-muted px-3.5 py-2.5 text-xs text-accent-text"
        >
          {info}
        </div>
      )}

      {/* LLM (OpenAI-compatible) Card */}
      <section className="surface-panel space-y-4 p-5">
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
              <Cpu className="h-4 w-4 text-accent-text" />
              LLM (OpenAI-compatible)
            </h2>
            <p className="mt-0.5 text-[11px] text-text-tertiary">
              Works with OpenAI, OpenRouter, Groq, Together, LM Studio, or
              Ollama-compatible endpoints.
            </p>
          </div>
          {status?.openai && (
            <span className="eco-pill eco-pill--green">
              {status.openai.modelName} · ••••{status.openai.tokenLast4}
            </span>
          )}
        </header>

        <div className="space-y-3.5">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>Provider Preset</Label>
              {activePreset === "groq" && (
                <a
                  href="https://console.groq.com/keys"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-accent-text underline underline-offset-2 hover:opacity-90"
                >
                  Get free Groq key
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
            <div
              role="tablist"
              aria-label="LLM provider preset"
              className="grid grid-cols-3 gap-1 rounded-lg border border-border-default bg-surface-inset p-1"
            >
              {(
                [
                  { id: "openai", label: "OpenAI" },
                  { id: "groq", label: "Groq · Free Tier" },
                  { id: "custom", label: "Custom / Local" },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="tab"
                  aria-selected={activePreset === preset.id}
                  onClick={() => applyPreset(preset.id)}
                  className={cn(
                    "rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer",
                    activePreset === preset.id
                      ? "border border-border-default bg-surface-elevated text-text-primary shadow-xs"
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
              placeholder={OAI_DEFAULT_BASE}
            />
            <p className="text-[10px] text-text-tertiary">
              {activePreset === "custom" ? (
                <>
                  OpenAI-compatible root, e.g. OpenRouter (
                  <code className="font-mono">
                    https://openrouter.ai/api/v1
                  </code>
                  ), Together, Ollama (
                  <code className="font-mono">http://localhost:11434/v1</code>),
                  or LM Studio.
                </>
              ) : (
                <>
                  API root URL, e.g.{" "}
                  <code className="font-mono">https://api.openai.com/v1</code>{" "}
                  or{" "}
                  <code className="font-mono">
                    https://api.groq.com/openai/v1
                  </code>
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
              placeholder={isGroqBase ? GROQ_DEFAULT_MODEL : OAI_DEFAULT_MODEL}
            />
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {activeModelChips.map((chip) => {
                const selected = oaiModel.trim() === chip;
                return (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => setOaiModel(chip)}
                    className={cn(
                      "rounded-md border px-2 py-0.5 font-mono text-[10px] transition-colors cursor-pointer",
                      selected
                        ? "border-accent/40 bg-accent-muted text-accent-text"
                        : "border-border-default bg-surface-elevated text-text-secondary hover:text-text-primary",
                    )}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
              <p className="text-[10px] text-text-tertiary">
                Optional cap per response. Blank uses provider default.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="oai-reasoning">Reasoning</Label>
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
              <p className="text-[10px] text-text-tertiary">
                Sent as <code className="font-mono">reasoning_effort</code> for
                reasoning models.
              </p>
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
              <p className="text-[10px] text-text-tertiary">
                Saved key:{" "}
                <code className="font-mono">
                  ••••{status.openai.tokenLast4}
                </code>
                . Leave blank to keep it while updating model or URL.
              </p>
            )}
          </div>

          {testResult && (
            <div
              role="status"
              className={cn(
                "rounded-md border px-3 py-2 text-xs",
                testResult.ok
                  ? "border-accent/30 bg-accent-muted text-accent-text"
                  : "border-destructive/30 bg-destructive-muted text-destructive",
              )}
            >
              {testResult.message}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              onClick={() => void saveOpenAI()}
              disabled={savingOai}
            >
              {savingOai ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="mr-1.5 h-3.5 w-3.5" />
              )}
              Save LLM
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
              Test LLM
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
          </div>
        </div>
      </section>

      {/* Speech-to-Text (STT) Card */}
      <section className="surface-panel space-y-4 p-5">
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
              <Mic className="h-4 w-4 text-accent-text" />
              Speech-to-Text (STT)
            </h2>
            <p className="mt-0.5 text-[11px] text-text-tertiary">
              Transcribes system audio (Copilot) and microphone dictation (Ask
              AI) directly from your device.
            </p>
          </div>
          {status?.sttProvider === "deepgram" && status.deepgram ? (
            <span className="eco-pill eco-pill--green">
              Deepgram · {status.deepgram.model || DG_DEFAULT_MODEL} · ••••
              {status.deepgram.tokenLast4}
            </span>
          ) : status?.sttProvider === "openai" &&
            status.openaiStt?.effectiveKeyConfigured ? (
            <span className="eco-pill eco-pill--green">
              OpenAI · {status.openaiStt.model}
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

        {/* Segmented Toggle */}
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
                ? "bg-surface-elevated text-text-primary shadow-sm border border-border-default"
                : "text-text-tertiary hover:text-text-secondary",
            )}
          >
            <span>OpenAI Speech-to-Text</span>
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
                ? "bg-surface-elevated text-text-primary shadow-sm border border-border-default"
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
          <div className="space-y-3.5">
            <label className="flex items-start gap-2.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={oaiSttUseLlmKey}
                onChange={(e) => setOaiSttUseLlmKey(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-border-default accent-accent cursor-pointer"
              />
              <span className="space-y-0.5">
                <span className="block font-medium text-text-primary">
                  Use same OpenAI API key &amp; Base URL as LLM
                </span>
                <span className="block text-[11px] text-text-tertiary">
                  {status?.openai
                    ? status.openai.host === "api.groq.com"
                      ? `Linked to api.groq.com (••••${status.openai.tokenLast4}) — auto-uses whisper-large-v3-turbo.`
                      : `Currently linked to ${status.openai.host} (••••${status.openai.tokenLast4}).`
                    : "Configure your LLM key above to share it automatically."}
                </span>
              </span>
            </label>

            {!oaiSttUseLlmKey && (
              <div className="space-y-3 rounded-lg border border-border-subtle bg-surface-inset/50 p-3">
                <div className="space-y-1.5">
                  <Label htmlFor="oai-stt-base">OpenAI STT Base URL</Label>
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                    placeholder="e.g. whisper-large-v3"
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

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                onClick={() => void saveOpenAIStt()}
                disabled={savingStt}
              >
                {savingStt ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="mr-1.5 h-3.5 w-3.5" />
                )}
                Save OpenAI STT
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
          <div className="space-y-3.5">
            <p className="rounded-md border border-border-subtle bg-surface-elevated px-3 py-2 text-[11px] leading-relaxed text-text-secondary">
              Deepgram offers{" "}
              <strong className="text-text-primary">$200 in free credit</strong>{" "}
              at{" "}
              <a
                href="https://console.deepgram.com"
                target="_blank"
                rel="noreferrer"
                className="text-accent-text underline underline-offset-2 hover:opacity-90"
              >
                console.deepgram.com
              </a>{" "}
              with <code className="font-mono text-[10px]">nova-3</code> for the
              fastest real-time WebSocket transcription.
            </p>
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
                <p className="text-[10px] text-text-tertiary">
                  Saved key:{" "}
                  <code className="font-mono">
                    ••••{status.deepgram.tokenLast4}
                  </code>
                  . Leave blank to keep it while updating model or URL.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                onClick={() => void saveDeepgram()}
                disabled={savingStt}
              >
                {savingStt ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="mr-1.5 h-3.5 w-3.5" />
                )}
                Save Deepgram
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
      </section>

      {/* System Prompts Card */}
      <section className="surface-panel space-y-4 p-5">
        <header>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
            <Sparkles className="h-4 w-4 text-accent-text" />
            System Prompts
          </h2>
          <p className="mt-0.5 text-[11px] text-text-tertiary">
            Stored locally in your app. Leave blank to use built-in defaults.
          </p>
        </header>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="copilot-prompt">Copilot System Prompt</Label>
            <button
              type="button"
              onClick={() => setCopilotPrompt(DEFAULT_PROMPTS.copilot)}
              className="inline-flex items-center gap-1 text-[11px] text-text-tertiary hover:text-accent-text transition-colors cursor-pointer"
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
            className="min-h-[120px] font-mono text-xs"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="ask-prompt">Ask AI System Prompt (optional)</Label>
            <button
              type="button"
              onClick={() => setAskPrompt("")}
              className="inline-flex items-center gap-1 text-[11px] text-text-tertiary hover:text-accent-text transition-colors cursor-pointer"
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
            className="min-h-[100px] font-mono text-xs"
          />
        </div>

        <Button type="button" size="sm" onClick={savePrompts}>
          <Save className="mr-1.5 h-3.5 w-3.5" />
          Save Prompts
        </Button>
      </section>

      {/* Terms, Privacy & Wipe Keys Card */}
      <section className="surface-panel space-y-4 p-5">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
              <KeyRound className="h-4 w-4 text-accent-text" />
              Terms, Privacy &amp; Wipe Keys
            </h2>
            <p className="mt-0.5 text-[11px] text-text-tertiary">
              Review what stays local vs. what platform telemetry collects, or
              erase all local credentials.
            </p>
          </div>
          {termsAccepted && (
            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-accent-text">
              <CheckCircle2 className="h-3 w-3" />
              Terms v{CURRENT_TERMS_VERSION}
            </span>
          )}
        </header>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setTermsOpen(true)}
          >
            <FileText className="mr-1.5 h-3.5 w-3.5" />
            Terms &amp; Data Policy
            <ExternalLink className="ml-1.5 h-3 w-3 opacity-70" />
          </Button>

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
      </section>
    </div>
  );
}
