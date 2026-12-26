"use client";

import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Save,
  Trash2,
  Zap,
} from "lucide-react";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatConnectionTestError, scrubSecrets } from "@/lib/api-errors";
import { openExternalUrl } from "@/lib/browser-utils";
import {
  type ByokStatus,
  ELECTRON_STORED_TOKEN,
  getByok,
  joinUrl,
  type ReasoningEffort,
  type SavedLlmProviderStatus,
  safeHost,
  setByok,
} from "@/lib/byok-local";
import {
  fetchWithTokenParamFallback,
  sanitizeApiKey,
  type TokenParamField,
} from "@/lib/byok-shared";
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

type LlmFieldErrorKey = "apiKey" | "baseUrl" | "model" | "maxTokens";
type LlmFieldErrors = Partial<Record<LlmFieldErrorKey, string>>;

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
  const [providerName, setProviderName] = useState("");
  const [oaiBase, setOaiBase] = useState(OAI_DEFAULT_BASE);
  const [oaiToken, setOaiToken] = useState("");
  const [oaiModel, setOaiModel] = useState(OAI_DEFAULT_MODEL);
  const [oaiMaxTokens, setOaiMaxTokens] = useState<string>(
    String(OAI_DEFAULT_MAX_TOKENS),
  );
  const [oaiReasoning, setOaiReasoning] = useState<ReasoningEffort>("off");
  const [customPresetSelected, setCustomPresetSelected] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(
    null,
  );
  const syncedProviderIdRef = useRef<string | null>(null);
  const [isAddingNew, setIsAddingNew] = useState(false);
  const [setActiveOnSave, setSetActiveOnSave] = useState(true);
  const [saving, setSaving] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    technicalDetails?: string;
  } | null>(null);
  const [showTestDetails, setShowTestDetails] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<LlmFieldErrors>({});

  const clearFieldError = (field: LlmFieldErrorKey) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const savedProviders: SavedLlmProviderStatus[] = status?.llmProviders ?? [];
  const activeProviderId = status?.activeLlmProviderId ?? null;
  const editingProvider =
    !isAddingNew && editingProviderId
      ? (savedProviders.find((p) => p.id === editingProviderId) ?? null)
      : null;

  const loadProviderIntoForm = (provider: SavedLlmProviderStatus) => {
    const nextBase = provider.baseUrl || OAI_DEFAULT_BASE;
    const isCustomProvider =
      nextBase.trim().replace(/\/+$/, "") !== OAI_DEFAULT_BASE;
    setIsAddingNew(false);
    setEditingProviderId(provider.id);
    syncedProviderIdRef.current = provider.id;
    setProviderName(provider.name || "");
    setOaiBase(nextBase);
    setOaiModel(provider.modelName || OAI_DEFAULT_MODEL);
    setOaiMaxTokens(
      typeof provider.maxTokens === "number" ? String(provider.maxTokens) : "",
    );
    setOaiReasoning(provider.reasoningEffort || "off");
    setOaiToken("");
    setShowApiKey(false);
    setCustomPresetSelected(false);
    setConfirmRemove(false);
    setAdvancedOpen(isCustomProvider);
    setTestResult(null);
    setShowTestDetails(false);
    setFieldErrors({});
  };

  const startAddingProvider = () => {
    setIsAddingNew(true);
    setEditingProviderId(null);
    syncedProviderIdRef.current = null;
    setProviderName("");
    setOaiBase(OAI_DEFAULT_BASE);
    setOaiModel(OAI_DEFAULT_MODEL);
    setOaiMaxTokens(String(OAI_DEFAULT_MAX_TOKENS));
    setOaiReasoning("off");
    setOaiToken("");
    setShowApiKey(false);
    setSetActiveOnSave(true);
    setCustomPresetSelected(false);
    setConfirmRemove(false);
    setAdvancedOpen(false);
    setTestResult(null);
    setShowTestDetails(false);
    setFieldErrors({});
  };

  useEffect(() => {
    if (isAddingNew) return;
    const providers = status?.llmProviders ?? [];
    const currentStillExists =
      editingProviderId && providers.some((p) => p.id === editingProviderId);

    // Avoid overwriting unsaved edits when status refreshes (e.g. Set Active or STT saved).
    if (
      currentStillExists &&
      syncedProviderIdRef.current === editingProviderId
    ) {
      return;
    }

    const target =
      (currentStillExists
        ? providers.find((p) => p.id === editingProviderId)
        : undefined) ??
      (status?.activeLlmProviderId
        ? providers.find((p) => p.id === status.activeLlmProviderId)
        : undefined) ??
      providers[0];

    if (target) {
      const nextBase = target.baseUrl || OAI_DEFAULT_BASE;
      const isCustomTarget =
        nextBase.trim().replace(/\/+$/, "") !== OAI_DEFAULT_BASE;
      setEditingProviderId(target.id);
      syncedProviderIdRef.current = target.id;
      setProviderName(target.name || "");
      setOaiBase(nextBase);
      setOaiModel(target.modelName || OAI_DEFAULT_MODEL);
      setOaiMaxTokens(
        typeof target.maxTokens === "number" ? String(target.maxTokens) : "",
      );
      setOaiReasoning(target.reasoningEffort || "off");
      if (isCustomTarget) {
        setAdvancedOpen(true);
      }
      return;
    }

    if (!status?.openai) {
      setEditingProviderId(null);
      syncedProviderIdRef.current = null;
      setProviderName("");
      setOaiBase(OAI_DEFAULT_BASE);
      setOaiModel(OAI_DEFAULT_MODEL);
      setOaiMaxTokens(String(OAI_DEFAULT_MAX_TOKENS));
      setOaiReasoning("off");
      setCustomPresetSelected(false);
      return;
    }
    if (status.openai.baseUrl) {
      setOaiBase(status.openai.baseUrl);
      if (
        status.openai.baseUrl.trim().replace(/\/+$/, "") !== OAI_DEFAULT_BASE
      ) {
        setAdvancedOpen(true);
      }
    }
    if (status.openai.modelName) setOaiModel(status.openai.modelName);
    if (typeof status.openai.maxTokens === "number") {
      setOaiMaxTokens(String(status.openai.maxTokens));
    } else {
      setOaiMaxTokens("");
    }
    setOaiReasoning(status.openai.reasoningEffort || "off");
  }, [status, isAddingNew, editingProviderId]);

  const normalizedBase = oaiBase.trim().replace(/\/+$/, "");
  const activePreset: LlmPreset =
    customPresetSelected || normalizedBase !== OAI_DEFAULT_BASE
      ? "compatible"
      : "openai";
  const activeCompatiblePreset =
    activePreset === "compatible"
      ? (COMPATIBLE_PROVIDER_PRESETS.find(
          (p) => normalizedBase === p.baseUrl.replace(/\/+$/, ""),
        ) ?? null)
      : null;
  const visibleModelChips =
    activePreset === "openai"
      ? OAI_MODEL_CHIPS
      : (activeCompatiblePreset?.modelChips ?? []);

  const applyPreset = (preset: LlmPreset) => {
    setTestResult(null);
    setShowTestDetails(false);
    setFieldErrors({});
    if (preset === "openai") {
      setCustomPresetSelected(false);
      setOaiBase(OAI_DEFAULT_BASE);
      if (!OAI_MODEL_CHIPS.includes(oaiModel.trim())) {
        setOaiModel(OAI_DEFAULT_MODEL);
      }
    } else {
      setCustomPresetSelected(true);
      setAdvancedOpen(true);
      if (normalizedBase === OAI_DEFAULT_BASE) {
        setOaiBase("");
      }
    }
  };

  const applyCompatiblePreset = (preset: CompatibleProviderPreset) => {
    setTestResult(null);
    setShowTestDetails(false);
    setFieldErrors({});
    setCustomPresetSelected(true);
    setAdvancedOpen(true);
    setOaiBase(preset.baseUrl);
    setOaiModel(preset.model);
    if (isAddingNew || !providerName.trim()) {
      setProviderName(preset.label.replace(/\s*\(.*?\)\s*/g, "").trim());
    }
  };

  const cleanedToken = sanitizeApiKey(oaiToken);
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
    setShowTestDetails(false);
    setFieldErrors({});

    const nextErrors: LlmFieldErrors = {};
    const tokenToSave = sanitizeApiKey(oaiToken);
    if (!editingProvider && !tokenToSave) {
      nextErrors.apiKey = "Enter your AI Provider API key.";
    }
    if (!oaiBase.trim()) {
      nextErrors.baseUrl = "Enter a valid AI Provider Base URL.";
    }
    if (!oaiModel.trim()) {
      nextErrors.model = "Enter an AI Provider model name.";
    }

    let maxTokens: number | undefined;
    const trimmedMax = oaiMaxTokens.trim();
    if (trimmedMax) {
      const n = Number(trimmedMax);
      if (!Number.isFinite(n) || n <= 0) {
        nextErrors.maxTokens = "Max tokens must be a positive number.";
      } else {
        maxTokens = Math.floor(n);
      }
    }

    const firstError =
      nextErrors.apiKey ??
      nextErrors.baseUrl ??
      nextErrors.model ??
      nextErrors.maxTokens;
    if (firstError) {
      setFieldErrors(nextErrors);
      if (nextErrors.baseUrl || nextErrors.model || nextErrors.maxTokens) {
        setAdvancedOpen(true);
      }
      onError(firstError);
      return;
    }

    setSaving(true);
    setConfirmRemove(false);
    try {
      const wasAddingNew = isAddingNew;
      const shouldActivate = editingProvider
        ? editingProvider.id === activeProviderId
        : setActiveOnSave;
      const res = await setByok({
        llmProvider: {
          id: editingProvider?.id,
          name: providerName.trim() || undefined,
          token: tokenToSave,
          baseUrl: oaiBase.trim(),
          modelName: oaiModel.trim(),
          maxTokens,
          reasoningEffort: oaiReasoning,
          setActive: shouldActivate,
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
        onInfo(
          wasAddingNew
            ? "AI provider added locally."
            : "AI provider saved locally.",
        );
        setOaiToken("");
        setShowApiKey(false);
        if (wasAddingNew) {
          setIsAddingNew(false);
          const nextProviders = res.status.llmProviders ?? [];
          const nextTarget =
            (shouldActivate && res.status.activeLlmProviderId
              ? nextProviders.find(
                  (p) => p.id === res.status.activeLlmProviderId,
                )
              : nextProviders[nextProviders.length - 1]) ?? null;
          setEditingProviderId(nextTarget?.id ?? null);
          syncedProviderIdRef.current = nextTarget?.id ?? null;
          if (nextTarget) {
            setProviderName(nextTarget.name || "");
          }
        }
        onStatusChange(res.status);
      }
    } catch (err) {
      onError(scrubSecrets(err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  const handleSetActive = async (providerId: string) => {
    onError(null);
    onInfo(null);
    setTestResult(null);
    setConfirmRemove(false);
    setSwitchingId(providerId);
    try {
      const res = await setByok({ activeLlmProviderId: providerId });
      if (!res.ok) {
        onError(res.error);
      } else {
        const picked = res.status.llmProviders.find((p) => p.id === providerId);
        onInfo(
          picked
            ? `Active AI provider switched to ${picked.name}.`
            : "Active AI provider updated.",
        );
        onStatusChange(res.status);
      }
    } catch (err) {
      onError(scrubSecrets(err instanceof Error ? err.message : String(err)));
    } finally {
      setSwitchingId(null);
    }
  };

  const handleTest = async () => {
    onError(null);
    onInfo(null);
    setTestResult(null);
    setShowTestDetails(false);

    const baseUrl = oaiBase.trim() || OAI_DEFAULT_BASE;
    const model = oaiModel.trim();
    if (!model) {
      setTestResult({ ok: false, message: "Enter a model name first." });
      return;
    }

    setTesting(true);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const runtime = await getByok();
      const savedRuntimeToken = editingProvider
        ? (runtime.llmProviders?.find((p) => p.id === editingProvider.id)
            ?.token ??
          (editingProvider.id === activeProviderId
            ? runtime.openai?.token
            : undefined) ??
          "")
        : "";
      const token =
        sanitizeApiKey(oaiToken) ||
        (window.electronAPI?.byok?.testLlm && editingProvider
          ? ELECTRON_STORED_TOKEN
          : savedRuntimeToken);
      if (!token) {
        setTestResult({
          ok: false,
          message: "Enter or save an AI Provider API key before testing.",
        });
        return;
      }

      if (window.electronAPI?.byok?.testLlm) {
        const res = await window.electronAPI.byok.testLlm({
          baseUrl,
          apiKey: token,
          model,
          providerId: editingProvider?.id,
        });
        trackAnalyticsEvent("byok_connection_tested", {
          category: "llm",
          provider: activePreset,
          model,
          ok: res.ok,
          latency_ms:
            typeof res.latencyMs === "number" ? res.latencyMs : undefined,
        });
        if (res.ok) {
          setTestResult({
            ok: true,
            message: `Connected · ${typeof res.latencyMs === "number" ? `${res.latencyMs}ms` : safeHost(baseUrl) || baseUrl}`,
          });
        } else {
          const formatted = formatConnectionTestError({
            status: res.status,
            rawMessage: res.message,
          });
          setTestResult({
            ok: false,
            message: formatted.message,
            technicalDetails: formatted.technicalDetails,
          });
        }
        return;
      }

      const url = joinUrl(baseUrl, "/chat/completions");
      const started = performance.now();
      const testMaxTokens = 16;
      const doPost = (tokenField: TokenParamField) =>
        fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "Reply with OK." }],
            ...(tokenField ? { [tokenField]: testMaxTokens } : {}),
            ...(oaiReasoning !== "off"
              ? { reasoning_effort: oaiReasoning }
              : {}),
            stream: false,
          }),
          signal: controller.signal,
        });

      const { response: res, errorText } = await fetchWithTokenParamFallback({
        url,
        model,
        maxTokens: testMaxTokens,
        send: doPost,
      });

      if (!res.ok) {
        const errBody =
          errorText !== undefined
            ? errorText
            : await res.text().catch(() => "");
        const formatted = formatConnectionTestError({
          status: res.status,
          statusText: res.statusText,
          body: errBody,
        });
        setTestResult({
          ok: false,
          message: formatted.message,
          technicalDetails: formatted.technicalDetails,
        });
        return;
      }

      setTestResult({
        ok: true,
        message: `Connected · ${Math.round(performance.now() - started)}ms`,
      });
    } catch (err) {
      const formatted = formatConnectionTestError({
        err,
        isTimeout: err instanceof Error && err.name === "AbortError",
      });
      setTestResult({
        ok: false,
        message: formatted.message,
        technicalDetails: formatted.technicalDetails,
      });
    } finally {
      window.clearTimeout(timeout);
      setTesting(false);
    }
  };

  const handleRemove = async (providerId?: string) => {
    onError(null);
    onInfo(null);
    setTestResult(null);
    setConfirmRemove(false);
    const idToRemove = providerId ?? editingProvider?.id;
    const res = idToRemove
      ? await setByok({ removeLlmProviderId: idToRemove })
      : await setByok({ openai: null });
    if (!res.ok) onError(res.error);
    else {
      onInfo("AI provider removed.");
      if (idToRemove && idToRemove === editingProviderId) {
        setEditingProviderId(res.status.activeLlmProviderId);
        setIsAddingNew(false);
      }
      onStatusChange(res.status);
    }
  };

  const selectedSavedProviderTab = isAddingNew
    ? "__add__"
    : (editingProviderId ?? savedProviders[0]?.id ?? "__add__");

  const handleSavedProviderTabChange = (nextValue: string) => {
    if (nextValue === "__add__") {
      startAddingProvider();
      return;
    }
    const provider = savedProviders.find((p) => p.id === nextValue);
    if (provider) {
      loadProviderIntoForm(provider);
    }
  };

  const providerForm = (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void handleSave();
      }}
    >
      <Tabs
        value={activePreset}
        onValueChange={(next) => applyPreset(next as LlmPreset)}
        idPrefix="llm-provider-mode"
        panelId="llm-provider-mode-panel"
      >
        <div className="space-y-1.5">
          <span
            id="llm-provider-mode-label"
            className="block text-xs font-medium text-text-secondary"
          >
            Provider Mode
          </span>
          <TabsList
            aria-labelledby="llm-provider-mode-label"
            className="grid grid-cols-2 gap-1 rounded-lg border border-border-default bg-surface-inset p-1"
          >
            {(
              [
                { id: "openai", label: "OpenAI" },
                { id: "compatible", label: "OpenAI-Compatible" },
              ] as const
            ).map((preset) => (
              <TabsTrigger
                key={preset.id}
                value={preset.id}
                className={cn(
                  "rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                  activePreset === preset.id
                    ? "border border-border-default bg-surface-elevated text-text-primary"
                    : "text-text-tertiary hover:text-text-secondary",
                )}
              >
                {preset.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <TabsContent value={activePreset} className="space-y-4">
          {activePreset === "compatible" && (
            <div className="-mt-1.5 flex flex-wrap items-center gap-1.5">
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

          <div className="space-y-1.5">
            <FormField id="oai-key" label="API Key" error={fieldErrors.apiKey}>
              {(fieldProps) => (
                <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                  <div className="relative min-w-[200px] flex-1">
                    <Input
                      {...fieldProps}
                      name="oaiKey"
                      type={showApiKey ? "text" : "password"}
                      value={oaiToken}
                      onChange={(e) => {
                        setOaiToken(e.target.value);
                        clearFieldError("apiKey");
                      }}
                      placeholder={
                        editingProvider
                          ? `Saved (••••${editingProvider.tokenLast4}) — leave blank to keep`
                          : "sk-..."
                      }
                      autoComplete="off"
                      spellCheck={false}
                      className="pr-9"
                    />
                    <button
                      type="button"
                      aria-label={showApiKey ? "Hide API key" : "Show API key"}
                      onClick={() => setShowApiKey((prev) => !prev)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-text-tertiary transition-colors hover:text-text-primary cursor-pointer"
                    >
                      {showApiKey ? (
                        <EyeOff className="h-3.5 w-3.5" aria-hidden />
                      ) : (
                        <Eye className="h-3.5 w-3.5" aria-hidden />
                      )}
                    </button>
                  </div>

                  <Button
                    type="submit"
                    size="sm"
                    disabled={saving}
                    className="h-9 shrink-0 px-3.5 cursor-pointer"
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
                    className="h-9 shrink-0 px-3 cursor-pointer"
                  >
                    {testing ? (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Zap className="mr-1.5 h-3.5 w-3.5" />
                    )}
                    Test Connection
                  </Button>
                </div>
              )}
            </FormField>
            {testResult?.ok && (
              <p
                role="status"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-text"
              >
                <span
                  aria-hidden
                  className="h-1.5 w-1.5 rounded-full bg-accent"
                />
                {testResult.message}
              </p>
            )}
            {testResult && !testResult.ok && (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive-muted/40 px-3.5 py-2.5 text-xs"
              >
                <div className="flex items-start gap-2 text-destructive">
                  <span
                    aria-hidden
                    className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-destructive"
                  />
                  <span>{testResult.message}</span>
                </div>
                {testResult.technicalDetails && (
                  <div className="mt-2 border-t border-destructive/20 pt-2">
                    <button
                      type="button"
                      aria-expanded={showTestDetails}
                      aria-controls="llm-test-technical-details"
                      onClick={() => setShowTestDetails((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
                    >
                      <span>Technical details</span>
                      <ChevronDown
                        className={cn(
                          "h-3.5 w-3.5 transition-transform duration-150",
                          showTestDetails && "rotate-180",
                        )}
                        aria-hidden
                      />
                    </button>
                    {showTestDetails && (
                      <pre
                        id="llm-test-technical-details"
                        className="mt-1.5 whitespace-pre-wrap break-all rounded-md border border-border-subtle bg-surface-inset p-2 font-mono text-[11px] text-text-secondary"
                      >
                        {testResult.technicalDetails}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            )}
            {mismatchedPreset && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-default bg-surface-elevated px-2.5 py-1.5 text-[11px] text-text-secondary">
                <span>
                  This looks like a <strong>{mismatchedPreset.label}</strong>{" "}
                  key, but Base URL is set to OpenAI.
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
          </div>

          <div className="border-t border-border-subtle pt-3">
            <button
              type="button"
              aria-expanded={advancedOpen}
              aria-controls="advanced-provider-options"
              onClick={() => setAdvancedOpen((prev) => !prev)}
              className="group flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-overlay/60 cursor-pointer"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-text-primary">
                  Advanced provider options
                </div>
                <div className="mt-0.5 text-[11px] text-text-secondary">
                  Provider name, Base URL, Model, Max Tokens, Reasoning Effort
                </div>
              </div>
              <ChevronRight
                aria-hidden
                className={cn(
                  "h-4 w-4 shrink-0 text-text-tertiary transition-transform duration-150 group-hover:text-text-primary",
                  advancedOpen && "rotate-90",
                )}
              />
            </button>

            {advancedOpen && (
              <div
                id="advanced-provider-options"
                className="mt-3 space-y-3.5 border-t border-border-subtle/70 pt-3.5"
              >
                <FormField
                  id="oai-name"
                  label={
                    <>
                      Provider Name{" "}
                      <span className="font-normal text-text-tertiary">
                        (optional — auto-filled from URL)
                      </span>
                    </>
                  }
                >
                  {(fieldProps) => (
                    <Input
                      {...fieldProps}
                      name="oaiName"
                      value={providerName}
                      onChange={(e) => setProviderName(e.target.value)}
                      placeholder={
                        activeCompatiblePreset?.label
                          .replace(/\s*\(.*?\)\s*/g, "")
                          .trim() ||
                        (activePreset === "openai" ? "OpenAI" : "My Provider")
                      }
                    />
                  )}
                </FormField>

                <FormField
                  id="oai-base"
                  label="Base URL"
                  description={
                    activePreset === "compatible" ? (
                      <>
                        Any OpenAI-format root URL or local runtime (e.g.{" "}
                        <code className="font-mono">
                          http://localhost:11434/v1
                        </code>
                        ).
                      </>
                    ) : undefined
                  }
                  error={fieldErrors.baseUrl}
                >
                  {(fieldProps) => (
                    <Input
                      {...fieldProps}
                      name="oaiBase"
                      value={oaiBase}
                      onChange={(e) => {
                        setCustomPresetSelected(false);
                        setOaiBase(e.target.value);
                        clearFieldError("baseUrl");
                      }}
                      placeholder={
                        activePreset === "compatible"
                          ? "https://your-provider.example.com/v1"
                          : OAI_DEFAULT_BASE
                      }
                    />
                  )}
                </FormField>

                <FormField
                  id="oai-model"
                  label="Model"
                  error={fieldErrors.model}
                >
                  {(fieldProps) => (
                    <>
                      <Input
                        {...fieldProps}
                        name="oaiModel"
                        value={oaiModel}
                        onChange={(e) => {
                          setOaiModel(e.target.value);
                          clearFieldError("model");
                        }}
                        placeholder={
                          activePreset === "compatible"
                            ? "gpt-6-luna, gemini-3.8-flash, openai/gpt-oss-120b"
                            : OAI_DEFAULT_MODEL
                        }
                      />
                      {visibleModelChips.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {visibleModelChips.map((chip) => {
                            const selected = oaiModel.trim() === chip;
                            return (
                              <button
                                key={chip}
                                type="button"
                                onClick={() => {
                                  setOaiModel(chip);
                                  clearFieldError("model");
                                }}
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
                    </>
                  )}
                </FormField>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <FormField
                    id="oai-max"
                    label={
                      <>
                        Max Tokens{" "}
                        <span className="font-normal text-text-tertiary">
                          (blank = default)
                        </span>
                      </>
                    }
                    error={fieldErrors.maxTokens}
                  >
                    {(fieldProps) => (
                      <Input
                        {...fieldProps}
                        name="oaiMaxTokens"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        value={oaiMaxTokens}
                        onChange={(e) => {
                          setOaiMaxTokens(e.target.value);
                          clearFieldError("maxTokens");
                        }}
                        placeholder={String(OAI_DEFAULT_MAX_TOKENS)}
                      />
                    )}
                  </FormField>

                  <FormField
                    id="oai-reasoning"
                    label="Reasoning Effort"
                    description={
                      <>
                        Default omits{" "}
                        <code className="font-mono">reasoning_effort</code>{" "}
                        (safe for non-reasoning models). Minimal or Low is
                        fastest for live interviews.
                      </>
                    }
                  >
                    {(fieldProps) => (
                      <select
                        {...fieldProps}
                        name="oaiReasoning"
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
                    )}
                  </FormField>
                </div>
              </div>
            )}
          </div>
        </TabsContent>
      </Tabs>

      {!editingProvider && savedProviders.length > 0 && (
        <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer select-none">
          <input
            type="checkbox"
            checked={setActiveOnSave}
            onChange={(e) => setSetActiveOnSave(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-border-default accent-[var(--color-accent)]"
          />
          Set as active provider after saving
        </label>
      )}

      {editingProvider && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3.5">
          {editingProvider.id !== activeProviderId && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={switchingId === editingProvider.id}
              onClick={() => void handleSetActive(editingProvider.id)}
            >
              {switchingId === editingProvider.id ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="mr-1.5 h-3.5 w-3.5" />
              )}
              Set Active
            </Button>
          )}

          {!confirmRemove ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setConfirmRemove(true)}
            >
              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
              Remove
            </Button>
          ) : (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => void handleRemove(editingProvider.id)}
              >
                Confirm remove
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setConfirmRemove(false)}
              >
                Cancel
              </Button>
            </div>
          )}
        </div>
      )}
    </form>
  );

  return (
    <section className="w-full">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-3">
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
            onClick={() => void openExternalUrl(PROVIDER_DOCS_URL)}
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

      {savedProviders.length > 0 ? (
        <Tabs
          value={selectedSavedProviderTab}
          onValueChange={handleSavedProviderTabChange}
          idPrefix="llm-saved-provider"
          panelId="llm-saved-provider-panel"
        >
          <TabsList
            aria-label="Saved AI providers"
            className="mb-4 flex flex-wrap items-center gap-1 rounded-lg border border-border-default bg-surface-inset p-1"
          >
            {savedProviders.map((provider) => {
              const isActive = provider.id === activeProviderId;
              const isSelected =
                !isAddingNew && provider.id === editingProviderId;
              return (
                <TabsTrigger
                  key={provider.id}
                  value={provider.id}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    isSelected
                      ? "border border-border-default bg-surface-elevated text-text-primary"
                      : "text-text-tertiary hover:text-text-secondary",
                  )}
                  title={
                    isActive
                      ? `${provider.name} (active) · ${provider.modelName}`
                      : `${provider.name} · ${provider.modelName}`
                  }
                >
                  <span>{provider.name}</span>
                  {isActive && (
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
            <TabsTrigger
              value="__add__"
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                isAddingNew
                  ? "border border-border-default bg-surface-elevated text-text-primary"
                  : "text-text-tertiary hover:text-text-secondary",
              )}
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              Add
            </TabsTrigger>
          </TabsList>

          <TabsContent value={selectedSavedProviderTab}>
            {providerForm}
          </TabsContent>
        </Tabs>
      ) : (
        providerForm
      )}
    </section>
  );
}
