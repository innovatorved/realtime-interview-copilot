"use client";

import { ExternalLink, Loader2, Save, Trash2, Zap } from "lucide-react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { scrubSecrets } from "@/lib/api-errors";
import {
  type ByokStatus,
  getByok,
  joinUrl,
  type ReasoningEffort,
  safeHost,
  setByok,
} from "@/lib/byok-local";
import { cn } from "@/lib/utils";
import {
  COMPATIBLE_PROVIDER_PRESETS,
  type CompatibleProviderPreset,
  type LlmPreset,
  OAI_DEFAULT_BASE,
  OAI_DEFAULT_MAX_TOKENS,
  OAI_DEFAULT_MODEL,
  OAI_MODEL_CHIPS,
  PROVIDER_DOCS_URL,
  REASONING_OPTIONS,
} from "./constants";

function cleanPastedKey(raw: string): string {
  return raw
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/^bearer\s+/i, "")
    .trim();
}

interface LlmSettingsSectionProps {
  status: ByokStatus | null;
  onStatusChange: (status: ByokStatus) => void;
  onError: (message: string | null) => void;
  onInfo: (message: string | null) => void;
}

export function LlmSettingsSection({
  status,
  onStatusChange,
  onError,
  onInfo,
}: LlmSettingsSectionProps) {
  const [oaiBase, setOaiBase] = useState(OAI_DEFAULT_BASE);
  const [oaiToken, setOaiToken] = useState("");
  const [oaiModel, setOaiModel] = useState(OAI_DEFAULT_MODEL);
  const [oaiMaxTokens, setOaiMaxTokens] = useState<string>(
    String(OAI_DEFAULT_MAX_TOKENS),
  );
  const [oaiReasoning, setOaiReasoning] = useState<ReasoningEffort>("off");
  const [customPresetSelected, setCustomPresetSelected] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!status?.openai) return;
    if (status.openai.baseUrl) setOaiBase(status.openai.baseUrl);
    if (status.openai.modelName) setOaiModel(status.openai.modelName);
    if (typeof status.openai.maxTokens === "number") {
      setOaiMaxTokens(String(status.openai.maxTokens));
    } else {
      setOaiMaxTokens("");
    }
    setOaiReasoning(status.openai.reasoningEffort || "off");
  }, [status]);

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

  const applyCompatiblePreset = (preset: CompatibleProviderPreset) => {
    setTestResult(null);
    setCustomPresetSelected(true);
    setOaiBase(preset.baseUrl);
    setOaiModel(preset.model);
  };

  const cleanedToken = cleanPastedKey(oaiToken);
  const mismatchedPreset: CompatibleProviderPreset | null =
    normalizedBase === OAI_DEFAULT_BASE && cleanedToken
      ? cleanedToken.startsWith("gsk_")
        ? (COMPATIBLE_PROVIDER_PRESETS.find((p) => p.id === "groq") ?? null)
        : cleanedToken.startsWith("sk-or-")
          ? (COMPATIBLE_PROVIDER_PRESETS.find((p) => p.id === "openrouter") ??
            null)
          : cleanedToken.startsWith("AIza")
            ? (COMPATIBLE_PROVIDER_PRESETS.find((p) => p.id === "gemini") ??
              null)
            : null
      : null;

  const handleSave = async () => {
    onError(null);
    onInfo(null);
    setTestResult(null);

    const tokenToSave = cleanPastedKey(oaiToken);
    if (!status?.openai && !tokenToSave) {
      onError("Enter your OpenAI-compatible API key.");
      return;
    }
    if (!oaiBase.trim()) {
      onError("Enter a valid LLM Base URL.");
      return;
    }
    if (!oaiModel.trim()) {
      onError("Enter an LLM model name.");
      return;
    }

    let maxTokens: number | undefined;
    const trimmedMax = oaiMaxTokens.trim();
    if (trimmedMax) {
      const n = Number(trimmedMax);
      if (!Number.isFinite(n) || n <= 0) {
        onError("Max tokens must be a positive number.");
        return;
      }
      maxTokens = Math.floor(n);
    }

    setSaving(true);
    try {
      const res = await setByok({
        openai: {
          token: tokenToSave,
          baseUrl: oaiBase.trim(),
          modelName: oaiModel.trim(),
          maxTokens,
          reasoningEffort: oaiReasoning,
        },
      });
      if (!res.ok) {
        onError(res.error);
      } else {
        trackAnalyticsEvent("byok_key_saved", {
          category: "llm",
          provider: activePreset,
          model: oaiModel.trim(),
          is_custom_host: normalizedBase !== OAI_DEFAULT_BASE,
          has_new_key: Boolean(oaiToken.trim()),
        });
        onInfo("AI provider saved locally.");
        setOaiToken("");
        onStatusChange(res.status);
      }
    } catch (err) {
      onError(
        scrubSecrets(err instanceof Error ? err.message : String(err)),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    onError(null);
    onInfo(null);
    setTestResult(null);

    const baseUrl = oaiBase.trim() || OAI_DEFAULT_BASE;
    const model = oaiModel.trim() || OAI_DEFAULT_MODEL;
    if (!model) {
      setTestResult({ ok: false, message: "Enter a model name first." });
      return;
    }

    setTesting(true);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const runtime = await getByok();
      const token = cleanPastedKey(oaiToken) || runtime.openai?.token || "";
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
        trackAnalyticsEvent("byok_connection_tested", {
          category: "llm",
          provider: activePreset,
          model,
          ok: res.ok,
          latency_ms: typeof res.latencyMs === "number" ? res.latencyMs : undefined,
        });
        setTestResult({
          ok: res.ok,
          message: res.ok
            ? `Connected · ${typeof res.latencyMs === "number" ? `${res.latencyMs}ms` : safeHost(baseUrl) || baseUrl}`
            : scrubSecrets(res.message),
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
            message: scrubSecrets(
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
          message: scrubSecrets(
            `HTTP ${res.status} ${res.statusText}${errBody ? `: ${errBody.slice(0, 180)}` : ""}`,
          ),
        });
        return;
      }

      setTestResult({
        ok: true,
        message: `Connected · ${Math.round(performance.now() - started)}ms`,
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "AbortError"
          ? "Request timed out after 15s."
          : err instanceof Error
            ? err.message
            : String(err);
      setTestResult({ ok: false, message: scrubSecrets(msg) });
    } finally {
      window.clearTimeout(timeout);
      setTesting(false);
    }
  };

  const handleRemove = async () => {
    onError(null);
    onInfo(null);
    setTestResult(null);
    const res = await setByok({ openai: null });
    if (!res.ok) onError(res.error);
    else {
      onInfo("AI provider removed.");
      onStatusChange(res.status);
    }
  };

  return (
    <section className="w-full">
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
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (window.electronAPI?.openExternal) {
                void window.electronAPI.openExternal(PROVIDER_DOCS_URL);
              } else {
                window.open(PROVIDER_DOCS_URL, "_blank", "noopener,noreferrer");
              }
            }}
            className="inline-flex items-center gap-1 rounded-md border border-border-default bg-surface-elevated px-2 py-1 text-[11px] font-medium text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
          >
            Setup Guide
            <ExternalLink className="h-3 w-3" />
          </button>
          {status?.openai && (
            <span className="eco-pill">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              {status.openai.modelName} · ••••{status.openai.tokenLast4}
            </span>
          )}
        </div>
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
          {activePreset === "compatible" && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] text-text-tertiary">
                Quick fill:
              </span>
              {COMPATIBLE_PROVIDER_PRESETS.map((preset) => {
                const selected =
                  normalizedBase === preset.baseUrl.replace(/\/+$/, "");
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyCompatiblePreset(preset)}
                    className={cn(
                      "rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                      selected
                        ? "border-border-strong bg-surface-active text-text-primary"
                        : "border-border-default bg-surface-elevated text-text-secondary hover:text-text-primary",
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          )}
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
                <code className="font-mono">http://localhost:11434/v1</code>).
              </>
            ) : (
              <>
                OpenAI API root (
                <code className="font-mono">https://api.openai.com/v1</code>).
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
              Default 2048 tokens for full coding &amp; system design answers.
              Blank uses provider default.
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
          {mismatchedPreset && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-default bg-surface-elevated px-2.5 py-1.5 text-[11px] text-text-secondary">
              <span>
                This looks like a <strong>{mismatchedPreset.label}</strong> key,
                but Base URL is set to OpenAI.
              </span>
              <button
                type="button"
                onClick={() => applyCompatiblePreset(mismatchedPreset)}
                className="rounded border border-border-strong bg-surface-active px-2 py-0.5 text-[10px] font-medium text-text-primary hover:opacity-90 cursor-pointer"
              >
                Switch to {mismatchedPreset.label}
              </button>
            </div>
          )}
          {status?.openai && (
            <p className="text-[11px] text-text-tertiary">
              Saved key:{" "}
              <code className="font-mono">••••{status.openai.tokenLast4}</code>.
              Leave blank to keep it while updating model or URL.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
          <Button
            type="button"
            size="sm"
            onClick={() => void handleSave()}
            disabled={saving}
            className="bg-primary text-on-primary hover:bg-primary-pressed"
          >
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
            variant="secondary"
            onClick={() => void handleTest()}
            disabled={testing}
          >
            {testing ? (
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
              onClick={() => void handleRemove()}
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
  );
}
