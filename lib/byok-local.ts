"use client";

import type {
  ByokRuntime,
  ByokStatus,
  DeepgramKeys,
  OpenAIKeys,
  OpenAISttKeys,
  ReasoningEffort,
  SttProvider,
} from "@/electron";

export type {
  ByokRuntime,
  ByokStatus,
  DeepgramKeys,
  OpenAIKeys,
  OpenAISttKeys,
  ReasoningEffort,
  SttProvider,
};

export type ResolvedSttConfig =
  | {
      provider: "deepgram";
      token: string;
      baseUrl: string;
      host: string;
      model: string;
    }
  | {
      provider: "openai";
      token: string;
      baseUrl: string;
      host: string;
      model: string;
      language?: string;
      isOfficialOpenAi: boolean;
    };

let cached: ByokRuntime | null = null;
let inflight: Promise<ByokRuntime> | null = null;

const LS_KEY = "byok.runtime.v1";
const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_STT_MODEL = "gpt-4o-mini-transcribe";
const OPENAI_ONLY_STT_MODELS = new Set([
  "gpt-4o-mini-transcribe",
  "gpt-4o-transcribe",
  "whisper-1",
]);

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

function resolveProvider(cfg: ByokRuntime): SttProvider {
  if (cfg.sttProvider === "openai" || cfg.sttProvider === "deepgram") {
    return cfg.sttProvider;
  }
  if (cfg.deepgram?.token && !cfg.openaiStt && !cfg.openai?.token) {
    return "deepgram";
  }
  return "openai";
}

function mask(token?: string): string | undefined {
  if (!token) return undefined;
  if (token.length <= 4) return "••••";
  return `••••${token.slice(-4)}`;
}

function safeHost(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

function lsValidateUrl(u: string): string | null {
  try {
    new URL(u);
    return null;
  } catch {
    return "Invalid URL";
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
    if (
      parsed.sttProvider === "openai" ||
      parsed.sttProvider === "deepgram"
    ) {
      out.sttProvider = parsed.sttProvider;
    }
    if (parsed.deepgram && typeof parsed.deepgram === "object") {
      const d = parsed.deepgram as Partial<DeepgramKeys>;
      if (typeof d.token === "string" && typeof d.baseUrl === "string") {
        out.deepgram = {
          token: d.token,
          baseUrl: d.baseUrl,
          model: typeof d.model === "string" ? d.model : undefined,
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
  const sttProvider = resolveProvider(cfg);
  const stt = cfg.openaiStt;

  let openaiSttStatus: ByokStatus["openaiStt"] = null;
  if (stt || cfg.openai) {
    const useLlmKey = stt ? stt.useLlmKey : true;
    const effectiveToken = useLlmKey ? cfg.openai?.token : stt?.token;
    const effectiveBaseUrl =
      (useLlmKey ? cfg.openai?.baseUrl : stt?.baseUrl) ||
      DEFAULT_OPENAI_BASE_URL;
    openaiSttStatus = {
      useLlmKey,
      effectiveKeyConfigured: Boolean(effectiveToken && effectiveBaseUrl),
      tokenMasked: mask(effectiveToken),
      tokenLast4: effectiveToken ? effectiveToken.slice(-4) : undefined,
      baseUrl: effectiveBaseUrl,
      host: safeHost(effectiveBaseUrl),
      model: stt?.model?.trim() || DEFAULT_OPENAI_STT_MODEL,
      language: stt?.language?.trim() || undefined,
    };
  }

  return {
    sttProvider,
    deepgram: cfg.deepgram
      ? {
          tokenMasked: mask(cfg.deepgram.token),
          tokenLast4: cfg.deepgram.token.slice(-4),
          baseUrl: cfg.deepgram.baseUrl,
          host: safeHost(cfg.deepgram.baseUrl),
          model: cfg.deepgram.model,
        }
      : null,
    openai: cfg.openai
      ? {
          tokenMasked: mask(cfg.openai.token),
          tokenLast4: cfg.openai.token.slice(-4),
          baseUrl: cfg.openai.baseUrl,
          host: safeHost(cfg.openai.baseUrl),
          modelName: cfg.openai.modelName,
          maxTokens: cfg.openai.maxTokens,
          reasoningEffort: cfg.openai.reasoningEffort,
        }
      : null,
    openaiStt: openaiSttStatus,
    encryptionAvailable: false,
  };
}

export async function getByok(): Promise<ByokRuntime> {
  if (cached) return cached;
  if (inflight) return inflight;
  if (!hasElectron()) {
    cached = lsLoad();
    return cached;
  }
  inflight = window
    .electronAPI!.byok.getRuntime()
    .then((cfg) => {
      cached = cfg || {};
      inflight = null;
      return cached;
    })
    .catch((err) => {
      inflight = null;
      throw err;
    });
  return inflight;
}

export function clearByokCache(): void {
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

type SetPartial = {
  sttProvider?: SttProvider;
  deepgram?: DeepgramKeys | null;
  openai?: OpenAIKeys | null;
  openaiStt?: OpenAISttKeys | null;
};

export async function setByok(
  partial: SetPartial,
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
    return { ok: false, error: "Settings only available in the browser or desktop app." };
  }

  const next: ByokRuntime = { ...lsLoad() };

  if (partial.sttProvider !== undefined) {
    if (
      partial.sttProvider !== "openai" &&
      partial.sttProvider !== "deepgram"
    ) {
      return { ok: false, error: "sttProvider must be openai or deepgram" };
    }
    next.sttProvider = partial.sttProvider;
  }

  if (partial.deepgram !== undefined) {
    if (partial.deepgram === null) {
      delete next.deepgram;
    } else {
      const incomingToken = String(partial.deepgram.token || "").trim();
      const token = incomingToken || next.deepgram?.token || "";
      const baseUrl = String(partial.deepgram.baseUrl || "").trim();
      if (!token || !baseUrl) {
        return { ok: false, error: "deepgram: token and baseUrl required" };
      }
      if (lsValidateUrl(baseUrl)) {
        return { ok: false, error: "deepgram baseUrl is not a valid URL" };
      }
      const model = String(partial.deepgram.model || "").trim() || undefined;
      next.deepgram = { token, baseUrl, model };
    }
  }

  if (partial.openai !== undefined) {
    if (partial.openai === null) {
      delete next.openai;
    } else {
      const incomingToken = String(partial.openai.token || "").trim();
      const token = incomingToken || next.openai?.token || "";
      const baseUrl = String(partial.openai.baseUrl || "").trim();
      const modelName = String(partial.openai.modelName || "").trim();
      if (!token || !baseUrl || !modelName) {
        return {
          ok: false,
          error: "openai: token, baseUrl and modelName required",
        };
      }
      if (lsValidateUrl(baseUrl)) {
        return { ok: false, error: "openai baseUrl is not a valid URL" };
      }
      let maxTokens: number | undefined;
      if (
        typeof partial.openai.maxTokens === "number" &&
        Number.isFinite(partial.openai.maxTokens) &&
        partial.openai.maxTokens > 0
      ) {
        maxTokens = Math.min(Math.floor(partial.openai.maxTokens), 200000);
      }
      next.openai = {
        token,
        baseUrl,
        modelName,
        maxTokens,
        reasoningEffort: partial.openai.reasoningEffort,
      };
    }
  }

  if (partial.openaiStt !== undefined) {
    if (partial.openaiStt === null) {
      delete next.openaiStt;
    } else {
      const useLlmKey = Boolean(partial.openaiStt.useLlmKey);
      const model =
        String(partial.openaiStt.model || "").trim() ||
        DEFAULT_OPENAI_STT_MODEL;
      const language =
        String(partial.openaiStt.language || "").trim() || undefined;

      if (useLlmKey) {
        next.openaiStt = { useLlmKey: true, model, language };
      } else {
        const incomingToken = String(partial.openaiStt.token || "").trim();
        const token = incomingToken || next.openaiStt?.token || "";
        const baseUrl =
          String(partial.openaiStt.baseUrl || "").trim() ||
          next.openaiStt?.baseUrl ||
          DEFAULT_OPENAI_BASE_URL;
        if (!token) {
          return {
            ok: false,
            error: "openaiStt: API token is required when not reusing LLM key",
          };
        }
        if (lsValidateUrl(baseUrl)) {
          return { ok: false, error: "openaiStt baseUrl is not a valid URL" };
        }
        next.openaiStt = {
          useLlmKey: false,
          token,
          baseUrl,
          model,
          language,
        };
      }
    }
  }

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
  const provider = resolveProvider(cfg);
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
  let model = stt?.model?.trim() || DEFAULT_OPENAI_STT_MODEL;
  if (
    host === "api.groq.com" &&
    (!stt?.model?.trim() || OPENAI_ONLY_STT_MODELS.has(model))
  ) {
    model = "whisper-large-v3-turbo";
  }
  return {
    provider: "openai",
    token,
    baseUrl,
    host,
    model,
    language: stt?.language?.trim() || undefined,
    isOfficialOpenAi: host === "api.openai.com",
  };
}

export function joinUrl(base: string, suffix: string): string {
  const trimmed = base.replace(/\/+$/, "");
  return trimmed.endsWith("/v1") || trimmed.endsWith("/openai/v1")
    ? `${trimmed}${suffix}`
    : `${trimmed}/v1${suffix}`;
}

export function deepgramWssUrl(deepgramBaseUrl: string, qs: string): string {
  // Convert https://api.deepgram.com → wss://api.deepgram.com
  // and http://localhost:7860 → ws://localhost:7860 for local servers.
  const u = new URL(deepgramBaseUrl);
  u.protocol = u.protocol === "http:" ? "ws:" : "wss:";
  u.pathname = "/v1/listen";
  u.search = qs.startsWith("?") ? qs : `?${qs}`;
  return u.toString();
}
