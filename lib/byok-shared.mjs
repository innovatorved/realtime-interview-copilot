/** Shared BYOK helpers (plain ESM so both Next.js TS and Electron main can import). */

export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_OPENAI_STT_MODEL = "gpt-live-transcribe";
export const SSE_BUFFER_MAX = 2_000_000;

export function scrubSecrets(msg) {
  if (!msg) return "";
  return String(msg)
    .replace(/openai-insecure-api-key[^\s"',)}\]]*/gi, "[redacted-ws-key]")
    .replace(/Bearer\s+\S+/gi, "[redacted-bearer]")
    .replace(/Authorization:\s*Token\s+\S+/gi, "Authorization: [redacted-token]")
    .replace(/(^|[\s"'=])Token\s+[A-Za-z0-9._-]{16,}/gi, "$1[redacted-token]")
    .replace(/sk-[A-Za-z0-9._-]{8,}/g, "[redacted-key]")
    .replace(/gsk_[A-Za-z0-9._-]{8,}/g, "[redacted-key]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted-key]");
}

export function sanitizeApiKey(raw) {
  return String(raw || "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/^bearer\s+/i, "")
    .trim();
}

export function safeHost(url) {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

export function validateHttpUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function validateHttpOrWsUrl(raw) {
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" ||
      u.protocol === "http:" ||
      u.protocol === "wss:" ||
      u.protocol === "ws:"
    );
  } catch {
    return false;
  }
}

export function joinOpenAiUrl(base, suffix) {
  const trimmed = String(base || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(
      /\/(?:chat\/completions|completions|responses|models|audio\/transcriptions)$/i,
      "",
    )
    .replace(/\/+$/, "");
  return trimmed.endsWith("/v1") || trimmed.endsWith("/openai")
    ? `${trimmed}${suffix}`
    : `${trimmed}/v1${suffix}`;
}

export function isOpenRouterHost(baseUrl) {
  return safeHost(baseUrl).includes("openrouter.ai");
}

export function formatProviderHttpError(status, rawBody) {
  let detail = "";
  try {
    const parsed = JSON.parse(rawBody);
    if (typeof parsed?.error === "string") {
      detail = parsed.error;
    } else if (
      parsed?.error &&
      typeof parsed.error === "object" &&
      typeof parsed.error.message === "string"
    ) {
      detail = parsed.error.message;
    }
  } catch {
    detail = rawBody;
  }
  const cleanDetail = scrubSecrets(detail).trim().slice(0, 200);

  if (status === 401 || status === 403) {
    return cleanDetail
      ? `AI provider rejected your request (HTTP ${status}): ${cleanDetail}`
      : `AI provider rejected your request (HTTP ${status}). Check your API key in Settings.`;
  }
  if (status === 404) {
    return cleanDetail
      ? `AI endpoint or model not found (HTTP 404): ${cleanDetail}`
      : `AI endpoint or model not found (HTTP 404). Check your Base URL and Model in Settings.`;
  }
  if (status === 429) {
    return cleanDetail
      ? `Rate limit or quota error (HTTP 429): ${cleanDetail}`
      : `Rate limited by your AI provider (HTTP 429). Please wait a moment and try again.`;
  }
  return cleanDetail
    ? `AI provider error (HTTP ${status}): ${cleanDetail}`
    : `AI provider error (HTTP ${status}).`;
}

export function resolveSttProvider(cfg) {
  if (cfg?.sttProvider === "openai" || cfg?.sttProvider === "deepgram") {
    return cfg.sttProvider;
  }
  if (cfg?.deepgram?.token && !cfg?.openaiStt && !cfg?.openai?.token) {
    return "deepgram";
  }
  return "openai";
}

export function maskToken(token) {
  if (!token) return undefined;
  return token.length > 4 ? `••••${token.slice(-4)}` : "••••";
}

const VALID_REASONING = new Set(["off", "low", "medium", "high"]);

/**
 * Shared validator & merger for partial BYOK updates (used by both
 * Electron main `byok:set` and browser `lib/byok-local.ts` so both paths
 * enforce identical sanitization and validation rules).
 */
export function mergeByokPartial(current, partial) {
  if (!partial || typeof partial !== "object") {
    return { ok: false, error: "Invalid BYOK configuration payload." };
  }
  const next = { ...(current || {}) };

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
      const incomingToken = sanitizeApiKey(partial.deepgram.token);
      const token = incomingToken || next.deepgram?.token || "";
      const baseUrl = String(partial.deepgram.baseUrl || "").trim();
      if (!token || !baseUrl) {
        return { ok: false, error: "deepgram: token and baseUrl required" };
      }
      if (!validateHttpOrWsUrl(baseUrl)) {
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
      const incomingToken = sanitizeApiKey(partial.openai.token);
      const token = incomingToken || next.openai?.token || "";
      const baseUrl = String(partial.openai.baseUrl || "").trim();
      const modelName = String(partial.openai.modelName || "").trim();
      if (!token || !baseUrl || !modelName) {
        return {
          ok: false,
          error: "openai: token, baseUrl and modelName required",
        };
      }
      if (!validateHttpUrl(baseUrl)) {
        return { ok: false, error: "openai baseUrl is not a valid URL" };
      }
      let maxTokens;
      if (
        partial.openai.maxTokens !== undefined &&
        partial.openai.maxTokens !== null
      ) {
        const n = Number(partial.openai.maxTokens);
        if (!Number.isFinite(n) || n <= 0) {
          return { ok: false, error: "openai maxTokens must be a positive number" };
        }
        maxTokens = Math.min(Math.floor(n), 200000);
      }
      let reasoningEffort;
      if (partial.openai.reasoningEffort !== undefined) {
        const raw = String(partial.openai.reasoningEffort).trim().toLowerCase();
        if (!VALID_REASONING.has(raw)) {
          return {
            ok: false,
            error: "openai reasoningEffort must be off, low, medium, or high",
          };
        }
        reasoningEffort = raw;
      }
      next.openai = {
        token,
        baseUrl,
        modelName,
        maxTokens,
        reasoningEffort,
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
        const incomingToken = sanitizeApiKey(partial.openaiStt.token);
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
        if (!validateHttpUrl(baseUrl)) {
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

  return { ok: true, next };
}

export function buildMaskedByokStatus(cfg, encryptionAvailable) {
  const sttProvider = resolveSttProvider(cfg);
  const stt = cfg?.openaiStt;

  let openaiStt = null;
  if (stt || cfg?.openai) {
    const useLlmKey = stt ? Boolean(stt.useLlmKey) : true;
    const effectiveToken = useLlmKey ? cfg?.openai?.token : stt?.token;
    const effectiveBaseUrl =
      (useLlmKey ? cfg?.openai?.baseUrl : stt?.baseUrl) ||
      DEFAULT_OPENAI_BASE_URL;
    openaiStt = {
      useLlmKey,
      effectiveKeyConfigured: Boolean(effectiveToken && effectiveBaseUrl),
      tokenMasked: maskToken(effectiveToken),
      tokenLast4: effectiveToken ? effectiveToken.slice(-4) : undefined,
      baseUrl: effectiveBaseUrl,
      host: safeHost(effectiveBaseUrl),
      model: stt?.model?.trim() || DEFAULT_OPENAI_STT_MODEL,
      language: stt?.language?.trim() || undefined,
    };
  }

  return {
    sttProvider,
    deepgram: cfg?.deepgram
      ? {
          tokenMasked: maskToken(cfg.deepgram.token),
          tokenLast4: cfg.deepgram.token.slice(-4),
          baseUrl: cfg.deepgram.baseUrl,
          host: safeHost(cfg.deepgram.baseUrl),
          model: cfg.deepgram.model,
        }
      : null,
    openai: cfg?.openai
      ? {
          tokenMasked: maskToken(cfg.openai.token),
          tokenLast4: cfg.openai.token.slice(-4),
          baseUrl: cfg.openai.baseUrl,
          host: safeHost(cfg.openai.baseUrl),
          modelName: cfg.openai.modelName,
          maxTokens: cfg.openai.maxTokens,
          reasoningEffort: cfg.openai.reasoningEffort,
        }
      : null,
    openaiStt,
    encryptionAvailable,
  };
}
