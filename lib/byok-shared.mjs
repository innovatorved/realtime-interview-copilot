/** Shared BYOK helpers (plain ESM so both Next.js TS and Electron main can import). */

export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_OPENAI_STT_MODEL = "gpt-live-transcribe";
export const SSE_BUFFER_MAX = 2_000_000;
export const CONNECTION_TEST_TIMEOUT_MS = 15_000;

export function scrubSecrets(msg) {
  if (!msg) return "";
  return String(msg)
    .replace(/openai-insecure-api-key[^\s"',)}\]]*/gi, "[redacted-ws-key]")
    .replace(/Bearer\s+\S+/gi, "[redacted-bearer]")
    .replace(
      /Authorization:\s*Token\s+\S+/gi,
      "Authorization: [redacted-token]",
    )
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

export function normalizeUrlOrigin(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (
      u.protocol !== "http:" &&
      u.protocol !== "https:" &&
      u.protocol !== "ws:" &&
      u.protocol !== "wss:"
    ) {
      return "";
    }
    return `${u.protocol}//${u.host.toLowerCase()}`;
  } catch {
    return "";
  }
}

export function normalizeBasePath(pathname) {
  return String(pathname || "").replace(/\/+$/, "");
}

export function isLoopbackHost(hostname) {
  const host = String(hostname || "")
    .trim()
    .toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]"
  );
}

export function matchesHttpBaseUrl(candidateUrl, storedBaseUrl) {
  try {
    const c = new URL(String(candidateUrl || "").trim());
    const s = new URL(String(storedBaseUrl || "").trim());
    if (
      (c.protocol !== "http:" && c.protocol !== "https:") ||
      (s.protocol !== "http:" && s.protocol !== "https:")
    ) {
      return false;
    }
    if (c.username || c.password || c.search || c.hash) {
      return false;
    }
    if (
      c.protocol !== s.protocol ||
      c.host.toLowerCase() !== s.host.toLowerCase()
    ) {
      return false;
    }
    return normalizeBasePath(c.pathname) === normalizeBasePath(s.pathname);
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

export function buildDeepgramProjectsUrl(base) {
  const u = new URL(String(base || "").trim());
  if (u.protocol === "ws:") {
    u.protocol = "http:";
  } else if (u.protocol === "wss:") {
    u.protocol = "https:";
  }
  const basePath = u.pathname
    .replace(/\/+$/, "")
    .replace(/\/v1\/listen$/i, "")
    .replace(/\/v1\/projects$/i, "")
    .replace(/\/v1$/i, "");
  u.pathname = `${basePath}/v1/projects`;
  u.search = "";
  u.hash = "";
  return u.toString();
}

function isOpenRouterHost(baseUrl) {
  return safeHost(baseUrl).includes("openrouter.ai");
}

export const TOKEN_PARAM_CACHE_MAX = 128;

const DEFAULT_TOKEN_PARAM_MODES = [
  "max_completion_tokens",
  "max_tokens",
  "none",
];
const VALID_TOKEN_PARAM_MODES = new Set(DEFAULT_TOKEN_PARAM_MODES);
const tokenParamSupportCache = new Map();

function normalizeTokenParamUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    parsed.pathname = parsed.pathname.replace(/\/+$/, "");
    return parsed.toString();
  } catch {
    return raw.replace(/\/+$/, "");
  }
}

function makeTokenParamCacheKey(completionsUrl, model) {
  const normalizedUrl = normalizeTokenParamUrl(completionsUrl);
  const normalizedModel = String(model || "").trim();
  if (!normalizedUrl || !normalizedModel) return "";
  return `${normalizedUrl}\0${normalizedModel}`;
}

export function getCachedTokenParamMode(completionsUrl, model) {
  const key = makeTokenParamCacheKey(completionsUrl, model);
  if (!key) return undefined;
  return tokenParamSupportCache.get(key);
}

export function setCachedTokenParamMode(completionsUrl, model, mode) {
  if (!VALID_TOKEN_PARAM_MODES.has(mode)) return;
  const key = makeTokenParamCacheKey(completionsUrl, model);
  if (!key) return;
  if (tokenParamSupportCache.has(key)) {
    tokenParamSupportCache.delete(key);
  } else if (tokenParamSupportCache.size >= TOKEN_PARAM_CACHE_MAX) {
    const oldestKey = tokenParamSupportCache.keys().next().value;
    if (oldestKey !== undefined) {
      tokenParamSupportCache.delete(oldestKey);
    }
  }
  tokenParamSupportCache.set(key, mode);
}

export function clearTokenParamCache() {
  tokenParamSupportCache.clear();
}

function isTokenParamErrorText(rawBody) {
  const lower = String(rawBody || "").toLowerCase();
  return (
    lower.includes("max_completion_tokens") || lower.includes("max_tokens")
  );
}

/**
 * Sends a chat completions request using the cached token-limit parameter mode
 * first (`max_completion_tokens`, `max_tokens`, or `none`) and falls back on
 * token-parameter HTTP 400 errors. Records compatibility only on HTTP 2xx.
 */
export async function fetchWithTokenParamFallback({
  url,
  model,
  maxTokens,
  send,
}) {
  if (
    typeof maxTokens !== "number" ||
    !Number.isFinite(maxTokens) ||
    maxTokens <= 0
  ) {
    const response = await send(null);
    return { response };
  }

  const cachedMode = getCachedTokenParamMode(url, model);
  const modes = cachedMode
    ? [cachedMode, ...DEFAULT_TOKEN_PARAM_MODES.filter((m) => m !== cachedMode)]
    : DEFAULT_TOKEN_PARAM_MODES;

  for (let i = 0; i < modes.length; i += 1) {
    const mode = modes[i];
    const tokenField = mode === "none" ? null : mode;
    const response = await send(tokenField);

    if (response.ok) {
      setCachedTokenParamMode(url, model, mode);
      return { response, tokenParamMode: mode };
    }

    if (response.status !== 400 || i === modes.length - 1) {
      return { response };
    }

    let errorText = "";
    try {
      errorText = await response.text();
    } catch {
      /* ignore */
    }

    if (!isTokenParamErrorText(errorText)) {
      return { response, errorText };
    }
  }

  const response = await send(null);
  return { response };
}

/**
 * Streams an OpenAI-compatible chat completion over SSE, reusing
 * `fetchWithTokenParamFallback`, OpenRouter reasoning fields, split CR/LF
 * chunk-boundary normalization, and the `SSE_BUFFER_MAX` guard.
 */
export async function streamOpenAiChatCompletion({
  baseUrl,
  apiKey,
  model,
  messages,
  onDelta,
  maxTokens,
  reasoningEffort,
  signal,
  redirect,
  fetchImpl,
}) {
  const url = joinOpenAiUrl(baseUrl, "/chat/completions");
  const openRouter = isOpenRouterHost(baseUrl);
  const doFetch = fetchImpl ?? fetch;

  const buildBody = (tokenField) => {
    const body = { model, messages, stream: true };
    if (tokenField && typeof maxTokens === "number" && maxTokens > 0) {
      body[tokenField] = maxTokens;
    }
    if (reasoningEffort && reasoningEffort !== "off") {
      body.reasoning_effort = reasoningEffort;
      if (openRouter) {
        body.reasoning = { effort: reasoningEffort };
      }
    }
    return body;
  };

  const post = (body) =>
    doFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      ...(redirect ? { redirect } : {}),
      ...(signal ? { signal } : {}),
    });

  const { response: res, errorText } = await fetchWithTokenParamFallback({
    url,
    model,
    maxTokens,
    send: (tokenField) => post(buildBody(tokenField)),
  });

  if (!res.ok || !res.body) {
    let text = errorText ?? "";
    if (errorText === undefined) {
      try {
        text = await res.text();
      } catch {
        /* ignore */
      }
    }
    throw new Error(formatProviderHttpError(res.status, text));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processEvent = (eventStr) => {
    if (!eventStr.trim()) return false;
    const lines = eventStr.split("\n");
    const dataLines = lines
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""));
    if (dataLines.length === 0) return false;
    const data = dataLines.join("\n").trim();
    if (data === "[DONE]") return true;
    try {
      const parsed = JSON.parse(data);
      const delta =
        parsed?.choices?.[0]?.delta?.content ??
        parsed?.choices?.[0]?.message?.content ??
        "";
      if (typeof delta === "string" && delta.length > 0) {
        onDelta(delta);
      }
    } catch {
      /* ignore non-JSON SSE keepalives */
    }
    return false;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        const tail = decoder.decode().replace(/\r\n/g, "\n");
        if (tail) {
          buffer =
            buffer.endsWith("\r") && tail.startsWith("\n")
              ? `${buffer.slice(0, -1)}${tail}`
              : `${buffer}${tail}`;
        }
        if (buffer.trim()) {
          processEvent(buffer);
        }
        break;
      }

      const chunkText = decoder
        .decode(value, { stream: true })
        .replace(/\r\n/g, "\n");
      buffer =
        buffer.endsWith("\r") && chunkText.startsWith("\n")
          ? `${buffer.slice(0, -1)}${chunkText}`
          : `${buffer}${chunkText}`;
      if (buffer.length > SSE_BUFFER_MAX) {
        throw new Error("SSE buffer overflow");
      }

      let sepIdx;
      while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
        const eventStr = buffer.slice(0, sepIdx);
        buffer = buffer.slice(sepIdx + 2);
        if (processEvent(eventStr)) {
          await reader.cancel().catch(() => {});
          return;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Uploads an audio Blob to an OpenAI-compatible `/audio/transcriptions`
 * endpoint using multipart `FormData`, formats 401/403 and scrubbed HTTP
 * errors (attaching `err.status`), and parses JSON or plain-text responses.
 */
export async function transcribeOpenAiAudio({
  baseUrl,
  apiKey,
  model,
  blob,
  fileName = "audio.webm",
  language,
  prompt,
  signal,
  redirect,
  fetchImpl,
}) {
  const safeFileName = String(fileName || "audio.webm").trim() || "audio.webm";
  const trimmedLanguage = language ? String(language).trim() : "";
  const trimmedPrompt =
    typeof prompt === "string"
      ? prompt
          .replace(/[\x00-\x1f\x7f]+/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 500)
      : "";

  const form = new FormData();
  form.append("file", blob, safeFileName);
  form.append("model", model);
  if (trimmedLanguage) {
    form.append("language", trimmedLanguage);
  }
  if (trimmedPrompt) {
    form.append("prompt", trimmedPrompt);
  }

  const url = joinOpenAiUrl(baseUrl, "/audio/transcriptions");
  const doFetch = fetchImpl ?? fetch;
  const res = await doFetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: form,
    ...(redirect ? { redirect } : {}),
    ...(signal ? { signal } : {}),
  });

  if (!res.ok) {
    let detail = "";
    try {
      detail = await res.text();
    } catch {
      /* ignore */
    }
    const clean = scrubSecrets(detail).trim().slice(0, 180);
    const message =
      res.status === 401 || res.status === 403
        ? `Transcription API rejected your key (HTTP ${res.status}). Check Settings.`
        : clean
          ? `Transcription error (HTTP ${res.status}): ${clean}`
          : `Transcription error (HTTP ${res.status}).`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }

  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const data = await res.json();
    return typeof data?.text === "string" ? data.text.trim() : "";
  }
  const text = await res.text();
  return text.trim();
}

function nowMs() {
  return typeof globalThis.performance?.now === "function"
    ? globalThis.performance.now()
    : Date.now();
}

function resolveTimeoutMs(timeoutMs) {
  return typeof timeoutMs === "number" &&
    Number.isFinite(timeoutMs) &&
    timeoutMs > 0
    ? timeoutMs
    : CONNECTION_TEST_TIMEOUT_MS;
}

function formatTimeoutDuration(timeoutMs) {
  return timeoutMs >= 1000
    ? `${Math.round(timeoutMs / 1000)}s`
    : `${timeoutMs}ms`;
}

/**
 * Probes an OpenAI-compatible `/chat/completions` endpoint with token-limit
 * parameter fallback, optional `reasoning_effort`, configurable timeout, and
 * secret-scrubbed error reporting.
 */
export async function probeOpenAiChatConnection({
  baseUrl,
  apiKey,
  model,
  reasoningEffort,
  timeoutMs = CONNECTION_TEST_TIMEOUT_MS,
  redirect,
  fetchImpl,
}) {
  const trimmedBaseUrl = String(baseUrl || "").trim();
  const trimmedModel = String(model || "").trim();
  const cleanedApiKey = sanitizeApiKey(apiKey);

  if (!cleanedApiKey || !trimmedModel || !validateHttpUrl(trimmedBaseUrl)) {
    return {
      ok: false,
      message: "Base URL, API key, and model name are required.",
    };
  }

  const url = joinOpenAiUrl(trimmedBaseUrl, "/chat/completions");
  const doFetch = fetchImpl ?? fetch;
  const effectiveTimeoutMs = resolveTimeoutMs(timeoutMs);
  const controller = new AbortController();
  const timer = globalThis.setTimeout(
    () => controller.abort(),
    effectiveTimeoutMs,
  );
  const started = nowMs();

  const testMaxTokens = 16;
  const post = (tokenField) => {
    const body = {
      model: trimmedModel,
      messages: [{ role: "user", content: "Reply with OK." }],
      ...(tokenField ? { [tokenField]: testMaxTokens } : {}),
      ...(reasoningEffort && reasoningEffort !== "off"
        ? { reasoning_effort: reasoningEffort }
        : {}),
      stream: false,
    };
    return doFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cleanedApiKey}`,
      },
      body: JSON.stringify(body),
      ...(redirect ? { redirect } : {}),
      signal: controller.signal,
    });
  };

  try {
    const { response: res, errorText } = await fetchWithTokenParamFallback({
      url,
      model: trimmedModel,
      maxTokens: testMaxTokens,
      send: post,
    });

    const latencyMs = Math.max(0, Math.round(nowMs() - started));
    if (res.ok) {
      await res.body?.cancel().catch(() => {});
      return {
        ok: true,
        status: res.status,
        latencyMs,
        message: `Connected (${latencyMs}ms)`,
      };
    }

    let bodyText = errorText ?? "";
    if (errorText === undefined) {
      try {
        bodyText = await res.text();
      } catch {
        /* ignore */
      }
    }
    return {
      ok: false,
      status: res.status,
      latencyMs,
      message: scrubSecrets(formatProviderHttpError(res.status, bodyText)),
    };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(nowMs() - started));
    const isAbort =
      controller.signal.aborted ||
      (err instanceof Error && err.name === "AbortError");
    if (isAbort) {
      return {
        ok: false,
        latencyMs,
        message: `Connection test timed out after ${formatTimeoutDuration(effectiveTimeoutMs)}.`,
      };
    }
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      latencyMs,
      message: msg || "Failed to reach LLM provider.",
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Probes a Deepgram or OpenAI-compatible STT endpoint with URL validation,
 * configurable timeout, response body cancellation on HTTP 2xx, and
 * secret-scrubbed error reporting.
 */
export async function probeSttConnection({
  provider,
  baseUrl,
  apiKey,
  timeoutMs = CONNECTION_TEST_TIMEOUT_MS,
  redirect,
  fetchImpl,
}) {
  const normalizedProvider = provider === "deepgram" ? "deepgram" : "openai";
  const trimmedBaseUrl = String(baseUrl || "").trim();
  const cleanedApiKey = sanitizeApiKey(apiKey);
  const urlValid =
    normalizedProvider === "deepgram"
      ? validateHttpOrWsUrl(trimmedBaseUrl)
      : validateHttpUrl(trimmedBaseUrl);

  if (!cleanedApiKey || !urlValid) {
    return {
      ok: false,
      message:
        normalizedProvider === "deepgram"
          ? "Deepgram Base URL and API key are required."
          : "OpenAI STT Base URL and API key are required.",
    };
  }

  const targetUrl =
    normalizedProvider === "deepgram"
      ? buildDeepgramProjectsUrl(trimmedBaseUrl)
      : joinOpenAiUrl(trimmedBaseUrl, "/models");
  const authHeader =
    normalizedProvider === "deepgram"
      ? `Token ${cleanedApiKey}`
      : `Bearer ${cleanedApiKey}`;

  const doFetch = fetchImpl ?? fetch;
  const effectiveTimeoutMs = resolveTimeoutMs(timeoutMs);
  const controller = new AbortController();
  const timer = globalThis.setTimeout(
    () => controller.abort(),
    effectiveTimeoutMs,
  );
  const started = nowMs();

  try {
    const res = await doFetch(targetUrl, {
      method: "GET",
      headers: {
        Authorization: authHeader,
      },
      ...(redirect ? { redirect } : {}),
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, Math.round(nowMs() - started));

    if (res.ok) {
      await res.body?.cancel().catch(() => {});
      return {
        ok: true,
        status: res.status,
        latencyMs,
        message: `Connected (${latencyMs}ms)`,
      };
    }

    let bodyText = "";
    try {
      bodyText = await res.text();
    } catch {
      /* ignore */
    }
    return {
      ok: false,
      status: res.status,
      latencyMs,
      message: scrubSecrets(formatProviderHttpError(res.status, bodyText)),
    };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(nowMs() - started));
    const isAbort =
      controller.signal.aborted ||
      (err instanceof Error && err.name === "AbortError");
    if (isAbort) {
      return {
        ok: false,
        latencyMs,
        message: `Speech-to-text connection test timed out after ${formatTimeoutDuration(effectiveTimeoutMs)}.`,
      };
    }
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      latencyMs,
      message: msg || "Failed to reach speech-to-text provider.",
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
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

function maskToken(token) {
  if (!token) return undefined;
  return token.length > 4 ? `••••${token.slice(-4)}` : "••••";
}

const VALID_REASONING = new Set([
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export function inferProviderName(baseUrl) {
  const host = safeHost(baseUrl);
  if (host === "api.openai.com") return "OpenAI";
  if (host.includes("groq.com")) return "Groq";
  if (host.includes("openrouter.ai")) return "OpenRouter";
  if (host.includes("generativelanguage.googleapis.com")) return "Gemini";
  if (host.includes("anthropic.com")) return "Anthropic";
  if (host.includes("deepseek.com")) return "DeepSeek";
  if (host.includes("mistral.ai")) return "Mistral";
  if (host === "localhost:11434" || host === "127.0.0.1:11434") return "Ollama";
  return host || "Custom Provider";
}

function toOpenAiKeys(provider) {
  const out = {
    token: provider.token,
    baseUrl: provider.baseUrl,
    modelName: provider.modelName,
  };
  if (provider.maxTokens !== undefined) out.maxTokens = provider.maxTokens;
  if (provider.reasoningEffort !== undefined) {
    out.reasoningEffort = provider.reasoningEffort;
  }
  return out;
}

function normalizeLlmProviders(cfg) {
  if (Array.isArray(cfg?.llmProviders) && cfg.llmProviders.length > 0) {
    const providers = cfg.llmProviders
      .filter(
        (p) =>
          p &&
          typeof p === "object" &&
          typeof p.id === "string" &&
          p.id.trim() &&
          typeof p.token === "string" &&
          typeof p.baseUrl === "string" &&
          typeof p.modelName === "string",
      )
      .map((p) => ({
        id: p.id.trim(),
        name:
          typeof p.name === "string" && p.name.trim()
            ? p.name.trim()
            : inferProviderName(p.baseUrl),
        ...toOpenAiKeys(p),
      }));
    if (providers.length > 0) {
      const requestedId =
        typeof cfg.activeLlmProviderId === "string"
          ? cfg.activeLlmProviderId
          : null;
      const activeId = providers.some((p) => p.id === requestedId)
        ? requestedId
        : providers[0].id;
      return { providers, activeId };
    }
  }
  if (cfg?.openai?.token && cfg?.openai?.baseUrl && cfg?.openai?.modelName) {
    return {
      providers: [
        {
          id: "default",
          name: inferProviderName(cfg.openai.baseUrl),
          ...toOpenAiKeys(cfg.openai),
        },
      ],
      activeId: "default",
    };
  }
  return { providers: [], activeId: null };
}

function validateLlmFields(input, existingToken, existingBaseUrl) {
  const incomingToken = sanitizeApiKey(input?.token);
  const baseUrl = String(input?.baseUrl || "").trim();
  const modelName = String(input?.modelName || "").trim();
  if (!baseUrl || !modelName) {
    return {
      ok: false,
      error: "openai: token, baseUrl and modelName required",
    };
  }
  if (!validateHttpUrl(baseUrl)) {
    return { ok: false, error: "openai baseUrl is not a valid URL" };
  }
  const existingOrigin = existingBaseUrl
    ? normalizeUrlOrigin(existingBaseUrl)
    : "";
  const nextOrigin = normalizeUrlOrigin(baseUrl);
  const originChanged = Boolean(
    existingOrigin && nextOrigin !== existingOrigin,
  );
  if (originChanged && !incomingToken) {
    return {
      ok: false,
      error: "Changing the provider base URL requires entering a new API key.",
    };
  }
  const token = incomingToken || (originChanged ? "" : existingToken || "");
  if (!token) {
    return {
      ok: false,
      error: "openai: token, baseUrl and modelName required",
    };
  }
  let maxTokens;
  if (input?.maxTokens !== undefined && input?.maxTokens !== null) {
    const n = Number(input.maxTokens);
    if (!Number.isFinite(n) || n <= 0) {
      return { ok: false, error: "openai maxTokens must be a positive number" };
    }
    maxTokens = Math.min(Math.floor(n), 200000);
  }
  let reasoningEffort;
  if (input?.reasoningEffort !== undefined) {
    const raw = String(input.reasoningEffort).trim().toLowerCase();
    if (!VALID_REASONING.has(raw)) {
      return {
        ok: false,
        error:
          "openai reasoningEffort must be off, none, minimal, low, medium, high, xhigh, or max",
      };
    }
    reasoningEffort = raw;
  }
  return {
    ok: true,
    value: {
      token,
      baseUrl,
      modelName,
      maxTokens,
      reasoningEffort,
    },
  };
}

/**
 * Shared validator & merger for partial BYOK updates (used by both
 * Electron main `byok:set` and browser `lib/byok-local.ts` so both paths
 * enforce identical sanitization and validation rules).
 */
const MAX_CUSTOM_VOCABULARY_TERMS = 50;
const MAX_CUSTOM_VOCABULARY_TERM_LENGTH = 48;

export function normalizeCustomVocabulary(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item
      .replace(/[\x00-\x1f\x7f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_CUSTOM_VOCABULARY_TERM_LENGTH)
      .trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_CUSTOM_VOCABULARY_TERMS) break;
  }
  return out;
}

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
      const baseUrl = String(partial.deepgram.baseUrl || "").trim();
      if (!baseUrl) {
        return { ok: false, error: "deepgram: token and baseUrl required" };
      }
      if (!validateHttpOrWsUrl(baseUrl)) {
        return { ok: false, error: "deepgram baseUrl is not a valid URL" };
      }
      const existingOrigin = next.deepgram?.baseUrl
        ? normalizeUrlOrigin(next.deepgram.baseUrl)
        : "";
      const nextOrigin = normalizeUrlOrigin(baseUrl);
      const originChanged = Boolean(
        existingOrigin && nextOrigin !== existingOrigin,
      );
      if (originChanged && !incomingToken) {
        return {
          ok: false,
          error:
            "Changing the Deepgram base URL requires entering a new API key.",
        };
      }
      const token =
        incomingToken || (originChanged ? "" : next.deepgram?.token || "");
      if (!token) {
        return { ok: false, error: "deepgram: token and baseUrl required" };
      }
      const model = String(partial.deepgram.model || "").trim() || undefined;
      const language =
        String(partial.deepgram.language || "").trim() || undefined;
      next.deepgram = { token, baseUrl, model, language };
    }
  }

  if (partial.openai !== undefined) {
    if (partial.openai === null) {
      delete next.openai;
      const { providers, activeId } = normalizeLlmProviders(next);
      if (activeId) {
        const remaining = providers.filter((p) => p.id !== activeId);
        if (remaining.length > 0) {
          next.llmProviders = remaining;
          next.activeLlmProviderId = remaining[0].id;
          next.openai = toOpenAiKeys(remaining[0]);
        } else {
          delete next.llmProviders;
          delete next.activeLlmProviderId;
        }
      }
    } else {
      const validated = validateLlmFields(
        partial.openai,
        next.openai?.token,
        next.openai?.baseUrl,
      );
      if (!validated.ok) return validated;
      next.openai = validated.value;
      const { providers, activeId } = normalizeLlmProviders(current);
      if (activeId) {
        const idx = providers.findIndex((p) => p.id === activeId);
        if (idx >= 0) {
          providers[idx] = {
            ...providers[idx],
            ...validated.value,
          };
          next.llmProviders = providers;
          next.activeLlmProviderId = activeId;
        }
      } else {
        const id = "default";
        next.llmProviders = [
          {
            id,
            name: inferProviderName(validated.value.baseUrl),
            ...validated.value,
          },
        ];
        next.activeLlmProviderId = id;
      }
    }
  }

  if (partial.llmProvider !== undefined) {
    const incoming = partial.llmProvider;
    if (!incoming || typeof incoming !== "object") {
      return { ok: false, error: "Invalid llmProvider payload." };
    }
    const { providers, activeId } = normalizeLlmProviders(next);
    const requestedId =
      typeof incoming.id === "string" ? incoming.id.trim() : "";
    const existingIdx = requestedId
      ? providers.findIndex((p) => p.id === requestedId)
      : -1;
    const existing = existingIdx >= 0 ? providers[existingIdx] : null;
    const validated = validateLlmFields(
      incoming,
      existing?.token,
      existing?.baseUrl,
    );
    if (!validated.ok) return validated;

    const id =
      existing?.id ||
      requestedId ||
      `llm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const name =
      (typeof incoming.name === "string" && incoming.name.trim()) ||
      existing?.name ||
      inferProviderName(validated.value.baseUrl);
    const saved = { id, name, ...validated.value };

    if (existingIdx >= 0) {
      providers[existingIdx] = saved;
    } else {
      providers.push(saved);
    }
    next.llmProviders = providers;

    const shouldActivate =
      incoming.setActive === true || !activeId || activeId === id;
    if (shouldActivate) {
      next.activeLlmProviderId = id;
      next.openai = toOpenAiKeys(saved);
    } else {
      next.activeLlmProviderId = activeId;
      const activeProvider = providers.find((p) => p.id === activeId);
      if (activeProvider) {
        next.openai = toOpenAiKeys(activeProvider);
      }
    }
  }

  if (partial.activeLlmProviderId !== undefined) {
    const targetId = String(partial.activeLlmProviderId || "").trim();
    const { providers } = normalizeLlmProviders(next);
    const found = providers.find((p) => p.id === targetId);
    if (!found) {
      return { ok: false, error: "Selected AI provider not found." };
    }
    next.llmProviders = providers;
    next.activeLlmProviderId = found.id;
    next.openai = toOpenAiKeys(found);
  }

  if (partial.removeLlmProviderId !== undefined) {
    const removeId = String(partial.removeLlmProviderId || "").trim();
    const { providers, activeId } = normalizeLlmProviders(next);
    const remaining = providers.filter((p) => p.id !== removeId);
    if (remaining.length === providers.length) {
      return { ok: true, next };
    }
    if (remaining.length === 0) {
      delete next.llmProviders;
      delete next.activeLlmProviderId;
      delete next.openai;
    } else {
      next.llmProviders = remaining;
      const nextActiveId =
        activeId && activeId !== removeId ? activeId : remaining[0].id;
      next.activeLlmProviderId = nextActiveId;
      const activeProvider = remaining.find((p) => p.id === nextActiveId);
      if (activeProvider) {
        next.openai = toOpenAiKeys(activeProvider);
      }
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
        const baseUrl =
          String(partial.openaiStt.baseUrl || "").trim() ||
          next.openaiStt?.baseUrl ||
          DEFAULT_OPENAI_BASE_URL;
        if (!validateHttpUrl(baseUrl)) {
          return { ok: false, error: "openaiStt baseUrl is not a valid URL" };
        }
        const existingBaseUrl =
          next.openaiStt?.baseUrl ||
          (next.openaiStt?.token ? DEFAULT_OPENAI_BASE_URL : "");
        const existingOrigin = existingBaseUrl
          ? normalizeUrlOrigin(existingBaseUrl)
          : "";
        const nextOrigin = normalizeUrlOrigin(baseUrl);
        const originChanged = Boolean(
          existingOrigin && nextOrigin !== existingOrigin,
        );
        if (originChanged && !incomingToken) {
          return {
            ok: false,
            error:
              "Changing the OpenAI STT base URL requires entering a new API key.",
          };
        }
        const token =
          incomingToken || (originChanged ? "" : next.openaiStt?.token || "");
        if (!token) {
          return {
            ok: false,
            error: "openaiStt: API token is required when not reusing LLM key",
          };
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

  if (partial.customVocabulary !== undefined) {
    if (!Array.isArray(partial.customVocabulary)) {
      return { ok: false, error: "customVocabulary must be an array of terms" };
    }
    next.customVocabulary = normalizeCustomVocabulary(partial.customVocabulary);
  }

  if (partial.autoExtractVocabulary !== undefined) {
    next.autoExtractVocabulary = Boolean(partial.autoExtractVocabulary);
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

  const { providers: llmProviders, activeId: activeLlmProviderId } =
    normalizeLlmProviders(cfg);

  return {
    sttProvider,
    deepgram: cfg?.deepgram
      ? {
          tokenMasked: maskToken(cfg.deepgram.token),
          tokenLast4: cfg.deepgram.token.slice(-4),
          baseUrl: cfg.deepgram.baseUrl,
          host: safeHost(cfg.deepgram.baseUrl),
          model: cfg.deepgram.model,
          language: cfg.deepgram.language?.trim() || undefined,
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
    llmProviders: llmProviders.map((p) => ({
      id: p.id,
      name: p.name,
      tokenMasked: maskToken(p.token),
      tokenLast4: p.token.slice(-4),
      baseUrl: p.baseUrl,
      host: safeHost(p.baseUrl),
      modelName: p.modelName,
      maxTokens: p.maxTokens,
      reasoningEffort: p.reasoningEffort,
    })),
    activeLlmProviderId,
    openaiStt,
    customVocabulary: normalizeCustomVocabulary(cfg?.customVocabulary),
    autoExtractVocabulary: cfg?.autoExtractVocabulary !== false,
    encryptionAvailable,
  };
}
