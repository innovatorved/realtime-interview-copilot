"use client";

import type {
  ByokRuntime,
  ByokSetPayload,
  ByokStatus,
  DeepgramKeys,
  OpenAIKeys,
  OpenAISttKeys,
  ReasoningEffort,
  SavedLlmProvider,
  SavedLlmProviderStatus,
  SttProvider,
} from "@/electron";

export type {
  ByokRuntime,
  ByokSetPayload,
  ByokStatus,
  ReasoningEffort,
  SavedLlmProviderStatus,
  SttProvider,
};

export type ResolvedSttConfig =
  | {
      provider: "deepgram";
      token: string;
      baseUrl: string;
      host: string;
      model: string;
      language?: string;
      customVocabulary: string[];
      autoExtractVocabulary: boolean;
    }
  | {
      provider: "openai";
      token: string;
      baseUrl: string;
      host: string;
      model: string;
      language?: string;
      isOfficialOpenAi: boolean;
      customVocabulary: string[];
      autoExtractVocabulary: boolean;
    };

import {
  buildMaskedByokStatus,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_STT_MODEL,
  joinOpenAiUrl,
  mergeByokPartial,
  normalizeCustomVocabulary,
  resolveSttProvider,
  safeHost,
} from "@/lib/byok-shared";

export { safeHost };

export const ELECTRON_STORED_TOKEN = "__electron_stored__";

let cached: ByokRuntime | null = null;
let inflight: Promise<ByokRuntime> | null = null;

const LS_KEY = "byok.runtime.v1";

function hasElectron(): boolean {
  return typeof window !== "undefined" && !!window.electronAPI?.byok;
}

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof localStorage !== "undefined";
}

function dispatchByokUpdated(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("byok:updated"));
  }
}

// Browser-only fallback. Notes:
// - localStorage is *not* a secure secret store; it is readable by any script
//   running on the same origin. We only use it when the desktop keystore is
//   unavailable (i.e. running the Next.js app in a regular browser).
// - We never write through this path when Electron is present.
function lsLoad(): ByokRuntime {
  if (!isBrowser()) return {};
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: ByokRuntime = {};
    if (parsed.sttProvider === "openai" || parsed.sttProvider === "deepgram") {
      out.sttProvider = parsed.sttProvider;
    }
    if (parsed.deepgram && typeof parsed.deepgram === "object") {
      const d = parsed.deepgram as Partial<DeepgramKeys>;
      if (typeof d.token === "string" && typeof d.baseUrl === "string") {
        out.deepgram = {
          token: d.token,
          baseUrl: d.baseUrl,
          model: typeof d.model === "string" ? d.model : undefined,
          language: typeof d.language === "string" ? d.language : undefined,
        };
      }
    }
    if (parsed.openai && typeof parsed.openai === "object") {
      const o = parsed.openai as Partial<OpenAIKeys>;
      if (
        typeof o.token === "string" &&
        typeof o.baseUrl === "string" &&
        typeof o.modelName === "string"
      ) {
        out.openai = {
          token: o.token,
          baseUrl: o.baseUrl,
          modelName: o.modelName,
          maxTokens:
            typeof o.maxTokens === "number" && Number.isFinite(o.maxTokens)
              ? o.maxTokens
              : undefined,
          reasoningEffort: o.reasoningEffort,
        };
      }
    }
    if (Array.isArray(parsed.llmProviders)) {
      const providers: SavedLlmProvider[] = [];
      for (const item of parsed.llmProviders) {
        if (!item || typeof item !== "object") continue;
        const p = item as Partial<SavedLlmProvider>;
        if (
          typeof p.id === "string" &&
          p.id.trim() &&
          typeof p.token === "string" &&
          typeof p.baseUrl === "string" &&
          typeof p.modelName === "string"
        ) {
          providers.push({
            id: p.id.trim(),
            name: typeof p.name === "string" ? p.name.trim() : "",
            token: p.token,
            baseUrl: p.baseUrl,
            modelName: p.modelName,
            maxTokens:
              typeof p.maxTokens === "number" && Number.isFinite(p.maxTokens)
                ? p.maxTokens
                : undefined,
            reasoningEffort: p.reasoningEffort,
          });
        }
      }
      if (providers.length > 0) {
        out.llmProviders = providers;
      }
    }
    if (
      typeof parsed.activeLlmProviderId === "string" &&
      parsed.activeLlmProviderId.trim()
    ) {
      out.activeLlmProviderId = parsed.activeLlmProviderId.trim();
    }
    if (parsed.openaiStt && typeof parsed.openaiStt === "object") {
      const s = parsed.openaiStt as Partial<OpenAISttKeys>;
      out.openaiStt = {
        useLlmKey: Boolean(s.useLlmKey),
        token: typeof s.token === "string" ? s.token : undefined,
        baseUrl: typeof s.baseUrl === "string" ? s.baseUrl : undefined,
        model: typeof s.model === "string" ? s.model : undefined,
        language: typeof s.language === "string" ? s.language : undefined,
      };
    }
    if (Array.isArray(parsed.customVocabulary)) {
      out.customVocabulary = normalizeCustomVocabulary(parsed.customVocabulary);
    }
    if (typeof parsed.autoExtractVocabulary === "boolean") {
      out.autoExtractVocabulary = parsed.autoExtractVocabulary;
    }
    return out;
  } catch {
    return {};
  }
}

function lsSave(cfg: ByokRuntime) {
  if (!isBrowser()) return;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(cfg));
  } catch {
    /* ignore */
  }
}

function lsStatus(cfg: ByokRuntime): ByokStatus {
  return buildMaskedByokStatus(cfg, false);
}

let cacheEpoch = 0;

function runtimeFromElectronStatus(status: ByokStatus | null): ByokRuntime {
  if (!status) return {};
  const out: ByokRuntime = {
    sttProvider: status.sttProvider,
    customVocabulary: normalizeCustomVocabulary(status.customVocabulary),
    autoExtractVocabulary: status.autoExtractVocabulary !== false,
  };
  if (status.openai) {
    out.openai = {
      token: ELECTRON_STORED_TOKEN,
      baseUrl: status.openai.baseUrl,
      modelName: status.openai.modelName,
      maxTokens: status.openai.maxTokens,
      reasoningEffort: status.openai.reasoningEffort,
    };
  }
  if (status.deepgram) {
    out.deepgram = {
      token: ELECTRON_STORED_TOKEN,
      baseUrl: status.deepgram.baseUrl,
      model: status.deepgram.model,
      language: status.deepgram.language,
    };
  }
  if (status.openaiStt) {
    out.openaiStt = {
      useLlmKey: status.openaiStt.useLlmKey,
      token:
        !status.openaiStt.useLlmKey && status.openaiStt.effectiveKeyConfigured
          ? ELECTRON_STORED_TOKEN
          : undefined,
      baseUrl: status.openaiStt.baseUrl,
      model: status.openaiStt.model,
      language: status.openaiStt.language,
    };
  }
  return out;
}

export async function getByok(): Promise<ByokRuntime> {
  if (cached) return cached;
  if (inflight) return inflight;
  if (!hasElectron()) {
    cached = lsLoad();
    return cached;
  }
  const epoch = cacheEpoch;
  const pending = window
    .electronAPI!.byok.getStatus()
    .then((status) => {
      const resolved = runtimeFromElectronStatus(status);
      if (cacheEpoch === epoch) {
        cached = resolved;
        if (inflight === pending) inflight = null;
      }
      return resolved;
    })
    .catch((err) => {
      if (inflight === pending) inflight = null;
      throw err;
    });
  inflight = pending;
  return pending;
}

export function clearByokCache(): void {
  cacheEpoch++;
  cached = null;
  inflight = null;
}

export async function getByokStatus(): Promise<ByokStatus | null> {
  if (hasElectron()) {
    return window.electronAPI!.byok.getStatus();
  }
  if (!isBrowser()) return null;
  return lsStatus(lsLoad());
}

export async function setByok(
  partial: ByokSetPayload,
): Promise<{ ok: true; status: ByokStatus } | { ok: false; error: string }> {
  if (hasElectron()) {
    const res = await window.electronAPI!.byok.set(partial);
    clearByokCache();
    if (res.ok) {
      dispatchByokUpdated();
    }
    return res;
  }
  if (!isBrowser()) {
    return {
      ok: false,
      error: "Settings only available in the browser or desktop app.",
    };
  }

  const merged = mergeByokPartial(lsLoad(), partial);
  if (!merged.ok) {
    return merged;
  }
  const { next } = merged;

  lsSave(next);
  clearByokCache();
  dispatchByokUpdated();
  return { ok: true, status: lsStatus(next) };
}

export async function clearByok(): Promise<void> {
  if (hasElectron()) {
    await window.electronAPI!.byok.clear();
    clearByokCache();
    dispatchByokUpdated();
    return;
  }
  if (!isBrowser()) return;
  try {
    localStorage.removeItem(LS_KEY);
  } catch {
    /* ignore */
  }
  clearByokCache();
  dispatchByokUpdated();
}

export function isByokReady(status: ByokStatus | null): boolean {
  if (!status || !status.openai) return false;
  if (status.sttProvider === "deepgram") {
    return Boolean(status.deepgram);
  }
  if (status.openaiStt) {
    return status.openaiStt.effectiveKeyConfigured;
  }
  return true;
}

export function resolveSttConfig(cfg: ByokRuntime): ResolvedSttConfig {
  const provider = resolveSttProvider(cfg);
  const customVocabulary = normalizeCustomVocabulary(cfg.customVocabulary);
  const autoExtractVocabulary = cfg.autoExtractVocabulary !== false;
  if (provider === "deepgram") {
    const d = cfg.deepgram;
    if (!d?.token || !d?.baseUrl) {
      throw new Error(
        "Deepgram API key not configured. Open Settings and add your Deepgram base URL + API key.",
      );
    }
    return {
      provider: "deepgram",
      token: d.token,
      baseUrl: d.baseUrl,
      host: safeHost(d.baseUrl),
      model: d.model?.trim() || "nova-3",
      language: d.language?.trim() || undefined,
      customVocabulary,
      autoExtractVocabulary,
    };
  }

  const stt = cfg.openaiStt;
  const useLlmKey = stt ? stt.useLlmKey : true;
  const token = (useLlmKey ? cfg.openai?.token : stt?.token)?.trim() || "";
  const baseUrl =
    (useLlmKey ? cfg.openai?.baseUrl : stt?.baseUrl)?.trim() ||
    DEFAULT_OPENAI_BASE_URL;
  if (!token) {
    throw new Error(
      useLlmKey
        ? "OpenAI API key not configured. Open Settings and add your OpenAI API key."
        : "OpenAI Speech-to-Text API key not configured. Open Settings to add a key or reuse your LLM key.",
    );
  }
  const host = safeHost(baseUrl);
  const model = stt?.model?.trim() || DEFAULT_OPENAI_STT_MODEL;
  return {
    provider: "openai",
    token,
    baseUrl,
    host,
    model,
    language: stt?.language?.trim() || undefined,
    isOfficialOpenAi: host === "api.openai.com",
    customVocabulary,
    autoExtractVocabulary,
  };
}

export function joinUrl(base: string, suffix: string): string {
  return joinOpenAiUrl(base, suffix);
}

export function deepgramWssUrl(deepgramBaseUrl: string, qs: string): string {
  // Convert https://api.deepgram.com → wss://api.deepgram.com
  // and http://localhost:7860 → ws://localhost:7860 for local servers,
  // preserving explicit ws:// and any reverse-proxy path prefix.
  const u = new URL(deepgramBaseUrl);
  if (u.protocol === "http:" || u.protocol === "ws:") {
    u.protocol = "ws:";
  } else {
    u.protocol = "wss:";
  }
  const basePath = u.pathname.replace(/\/+$/, "");
  u.pathname = basePath.endsWith("/v1/listen")
    ? basePath
    : `${basePath}/v1/listen`;
  u.search = qs.startsWith("?") ? qs : `?${qs}`;
  return u.toString();
}
