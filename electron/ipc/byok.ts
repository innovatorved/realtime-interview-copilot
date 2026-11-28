import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { app, ipcMain, safeStorage } from "electron";

type SttProvider = "openai" | "deepgram";
type ReasoningEffort = "off" | "low" | "medium" | "high";

const STT_PROVIDERS = new Set<SttProvider>(["openai", "deepgram"]);
const REASONING_EFFORTS = new Set<ReasoningEffort>([
  "off",
  "low",
  "medium",
  "high",
]);

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_STT_MODEL = "gpt-4o-mini-transcribe";
const SSE_BUFFER_MAX = 2_000_000;
const TEST_LLM_TIMEOUT_MS = 15_000;

interface DeepgramKeys {
  token: string;
  baseUrl: string;
  model?: string;
}

interface OpenAIKeys {
  token: string;
  baseUrl: string;
  modelName: string;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
}

interface OpenAISttKeys {
  useLlmKey: boolean;
  token?: string;
  baseUrl?: string;
  model?: string;
  language?: string;
}

interface ByokConfig {
  sttProvider?: SttProvider;
  deepgram?: DeepgramKeys;
  openai?: OpenAIKeys;
  openaiStt?: OpenAISttKeys;
}

interface ByokSetPayload {
  sttProvider?: SttProvider;
  deepgram?: DeepgramKeys | null;
  openai?: OpenAIKeys | null;
  openaiStt?: OpenAISttKeys | null;
}

interface ChatStreamPayload {
  streamId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: unknown[];
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
}

interface TestLlmPayload {
  baseUrl: string;
  apiKey: string;
  model: string;
}

interface TranscribeAudioPayload {
  baseUrl: string;
  apiKey: string;
  model: string;
  language?: string;
  audioBytes: Uint8Array | ArrayBuffer;
  mimeType: string;
  fileName: string;
}

let cachedConfig: ByokConfig = {};
const BYOK_FILE = () => path.join(app.getPath("userData"), "byok.enc");
const KEY_FILE = () => path.join(app.getPath("userData"), "byok.key");

const activeStreams = new Map<
  string,
  { controller: AbortController; webContentsId: number }
>();
const hookedSenders = new Set<number>();

function scrubSecrets(msg: string): string {
  if (!msg) return "";
  return msg
    .replace(/openai-insecure-api-key[^\s"',)}\]]*/gi, "[redacted-ws-key]")
    .replace(/Bearer\s+\S+/gi, "[redacted-bearer]")
    .replace(/Token\s+\S+/gi, "[redacted-token]")
    .replace(/sk-[A-Za-z0-9._-]{8,}/g, "[redacted-key]")
    .replace(/gsk_[A-Za-z0-9._-]{8,}/g, "[redacted-key]");
}

function safeHost(u: string): string | null {
  try {
    return new URL(u).host.toLowerCase();
  } catch {
    return null;
  }
}

function joinOpenAiUrl(base: string, suffix: string): string {
  const trimmed = base.replace(/\/+$/, "");
  return trimmed.endsWith("/v1") || trimmed.endsWith("/openai/v1")
    ? `${trimmed}${suffix}`
    : `${trimmed}/v1${suffix}`;
}

function isOpenRouterHost(baseUrl: string): boolean {
  return (safeHost(baseUrl) ?? "").includes("openrouter.ai");
}

function validateHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function formatProviderHttpError(status: number, rawBody: string): string {
  let detail = "";
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: string } | string;
    };
    if (typeof parsed.error === "string") {
      detail = parsed.error;
    } else if (
      parsed.error &&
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
    return `AI provider rejected your request (HTTP ${status}). Check your API key in Settings.`;
  }
  if (status === 404) {
    return `AI endpoint or model not found (HTTP 404). Check your Base URL and Model in Settings.`;
  }
  if (status === 429) {
    return `Rate limited by your AI provider (HTTP 429). Please wait a moment and try again.`;
  }
  return cleanDetail
    ? `AI provider error (HTTP ${status}): ${cleanDetail}`
    : `AI provider error (HTTP ${status}).`;
}

function machineSalt(): Buffer {
  const parts = [
    os.hostname(),
    os.platform(),
    os.arch(),
    os.userInfo().username,
  ];
  return crypto.createHash("sha256").update(parts.join("|")).digest();
}

const SAFE_KEY_PREFIX = "SAFE1:";

function writeMasterSecret(file: string, secret: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(secret.toString("base64"));
    const payload = `${SAFE_KEY_PREFIX}${encrypted.toString("base64")}`;
    fs.writeFileSync(file, payload, { encoding: "utf8", mode: 0o600 });
  } else {
    fs.writeFileSync(file, secret, { mode: 0o600 });
  }
}

function loadOrCreateSecret(): Buffer {
  const file = KEY_FILE();
  try {
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file);
      const asUtf8 = raw.toString("utf8");
      if (asUtf8.startsWith(SAFE_KEY_PREFIX)) {
        if (safeStorage.isEncryptionAvailable()) {
          const payloadB64 = asUtf8.slice(SAFE_KEY_PREFIX.length);
          const decryptedB64 = safeStorage.decryptString(
            Buffer.from(payloadB64, "base64"),
          );
          const secret = Buffer.from(decryptedB64, "base64");
          if (secret.length >= 32) return secret;
        } else {
          console.error(
            "[byok] OS keychain unavailable to decrypt SAFE1 key file",
          );
        }
      } else if (raw.length >= 32) {
        // Legacy raw 32-byte key: upgrade transparently to SAFE1 OS Keychain wrap.
        if (safeStorage.isEncryptionAvailable()) {
          try {
            writeMasterSecret(file, raw);
          } catch (upgradeErr) {
            console.error(
              "[byok] key upgrade failed:",
              upgradeErr instanceof Error ? upgradeErr.message : upgradeErr,
            );
          }
        }
        return raw;
      }
    }
  } catch (err) {
    console.error(
      "[byok] read key failed:",
      err instanceof Error ? err.message : err,
    );
  }
  const secret = crypto.randomBytes(32);
  try {
    writeMasterSecret(file, secret);
  } catch (err) {
    console.error(
      "[byok] write key failed:",
      err instanceof Error ? err.message : err,
    );
  }
  return secret;
}

function deriveKey(): Buffer {
  const secret = loadOrCreateSecret();
  return crypto.scryptSync(secret, machineSalt(), 32, {
    N: 1 << 14,
    r: 8,
    p: 1,
  });
}

function encryptJson(obj: unknown): Buffer {
  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj), "utf-8");
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from("BYK1"), Buffer.from([1]), iv, tag, enc]);
}

function decryptJson(buf: Buffer): unknown {
  if (buf.length < 4 + 1 + 12 + 16) throw new Error("ciphertext too short");
  const magic = buf.subarray(0, 4).toString("ascii");
  if (magic !== "BYK1") throw new Error("bad magic");
  const iv = buf.subarray(5, 17);
  const tag = buf.subarray(17, 33);
  const ct = buf.subarray(33);
  const key = deriveKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(dec.toString("utf-8"));
}

function loadConfig(): ByokConfig {
  try {
    const file = BYOK_FILE();
    if (!fs.existsSync(file)) return {};
    const raw = fs.readFileSync(file);
    return decryptJson(raw) as ByokConfig;
  } catch (err) {
    console.error(
      "[byok] load failed:",
      err instanceof Error ? err.message : err,
    );
    return {};
  }
}

function saveConfig(cfg: ByokConfig) {
  const file = BYOK_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const buf = encryptJson(cfg);
  fs.writeFileSync(file, buf, { mode: 0o600 });
}

function resolveProvider(cfg: ByokConfig): SttProvider {
  if (cfg.sttProvider === "openai" || cfg.sttProvider === "deepgram") {
    return cfg.sttProvider;
  }
  if (cfg.deepgram?.token && !cfg.openaiStt && !cfg.openai?.token) {
    return "deepgram";
  }
  return "openai";
}

function maskToken(t?: string): string | undefined {
  if (!t) return undefined;
  return t.length > 4 ? `••••${t.slice(-4)}` : "••••";
}

function maskedConfig(cfg: ByokConfig) {
  const sttProvider = resolveProvider(cfg);
  const stt = cfg.openaiStt;

  let openaiSttStatus: {
    useLlmKey: boolean;
    effectiveKeyConfigured: boolean;
    tokenMasked?: string;
    tokenLast4?: string;
    baseUrl: string;
    host: string;
    model: string;
    language?: string;
  } | null = null;

  if (stt || cfg.openai) {
    const useLlmKey = stt ? stt.useLlmKey : true;
    const effectiveToken = useLlmKey ? cfg.openai?.token : stt?.token;
    const effectiveBaseUrl =
      (useLlmKey ? cfg.openai?.baseUrl : stt?.baseUrl) ||
      DEFAULT_OPENAI_BASE_URL;
    openaiSttStatus = {
      useLlmKey,
      effectiveKeyConfigured: Boolean(effectiveToken && effectiveBaseUrl),
      tokenMasked: maskToken(effectiveToken),
      tokenLast4: effectiveToken ? effectiveToken.slice(-4) : undefined,
      baseUrl: effectiveBaseUrl,
      host: safeHost(effectiveBaseUrl) || "",
      model: stt?.model?.trim() || DEFAULT_OPENAI_STT_MODEL,
      language: stt?.language?.trim() || undefined,
    };
  }

  return {
    sttProvider,
    deepgram: cfg.deepgram
      ? {
          tokenMasked: maskToken(cfg.deepgram.token),
          tokenLast4: cfg.deepgram.token.slice(-4),
          baseUrl: cfg.deepgram.baseUrl,
          host: safeHost(cfg.deepgram.baseUrl) || "",
          model: cfg.deepgram.model,
        }
      : null,
    openai: cfg.openai
      ? {
          tokenMasked: maskToken(cfg.openai.token),
          tokenLast4: cfg.openai.token.slice(-4),
          baseUrl: cfg.openai.baseUrl,
          host: safeHost(cfg.openai.baseUrl) || "",
          modelName: cfg.openai.modelName,
          maxTokens: cfg.openai.maxTokens,
          reasoningEffort: cfg.openai.reasoningEffort,
        }
      : null,
    openaiStt: openaiSttStatus,
    encryptionAvailable: true,
  };
}

function ensureSenderCleanup(sender: Electron.WebContents) {
  const wcId = sender.id;
  if (hookedSenders.has(wcId)) return;
  hookedSenders.add(wcId);
  sender.once("destroyed", () => {
    hookedSenders.delete(wcId);
    for (const [streamId, entry] of activeStreams.entries()) {
      if (entry.webContentsId === wcId) {
        entry.controller.abort();
        activeStreams.delete(streamId);
      }
    }
  });
}

export function initByokConfig(): void {
  cachedConfig = loadConfig();
}

export function registerByokIpc(): void {
  ipcMain.handle("byok:get-status", () => maskedConfig(cachedConfig));

  ipcMain.handle("byok:get-runtime", () => cachedConfig);

  ipcMain.handle("byok:set", (_e, partial: ByokSetPayload) => {
    const next: ByokConfig = { ...cachedConfig };

    if (partial.sttProvider !== undefined) {
      const provider = String(partial.sttProvider) as SttProvider;
      if (!STT_PROVIDERS.has(provider)) {
        return {
          ok: false as const,
          error: "sttProvider must be openai or deepgram",
        };
      }
      next.sttProvider = provider;
    }

    if (partial.deepgram !== undefined) {
      if (partial.deepgram === null) {
        delete next.deepgram;
      } else {
        const incomingToken = String(partial.deepgram.token || "").trim();
        const token = incomingToken || cachedConfig.deepgram?.token || "";
        const baseUrl = String(partial.deepgram.baseUrl || "").trim();
        if (!token || !baseUrl) {
          return {
            ok: false as const,
            error: "deepgram: token and baseUrl required",
          };
        }
        try {
          new URL(baseUrl);
        } catch {
          return {
            ok: false as const,
            error: "deepgram baseUrl is not a valid URL",
          };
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
        const token = incomingToken || cachedConfig.openai?.token || "";
        const baseUrl = String(partial.openai.baseUrl || "").trim();
        const modelName = String(partial.openai.modelName || "").trim();
        if (!token || !baseUrl || !modelName) {
          return {
            ok: false as const,
            error: "openai: token, baseUrl and modelName required",
          };
        }
        try {
          new URL(baseUrl);
        } catch {
          return {
            ok: false as const,
            error: "openai baseUrl is not a valid URL",
          };
        }
        let maxTokens: number | undefined;
        if (
          partial.openai.maxTokens !== undefined &&
          partial.openai.maxTokens !== null
        ) {
          const n = Number(partial.openai.maxTokens);
          if (!Number.isFinite(n) || n <= 0) {
            return {
              ok: false as const,
              error: "openai maxTokens must be a positive number",
            };
          }
          maxTokens = Math.min(Math.floor(n), 200000);
        }
        let reasoningEffort: ReasoningEffort | undefined;
        if (partial.openai.reasoningEffort !== undefined) {
          const r = String(partial.openai.reasoningEffort) as ReasoningEffort;
          if (!REASONING_EFFORTS.has(r)) {
            return {
              ok: false as const,
              error: "openai reasoningEffort must be off|low|medium|high",
            };
          }
          reasoningEffort = r;
        }
        next.openai = { token, baseUrl, modelName, maxTokens, reasoningEffort };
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
          const token = incomingToken || cachedConfig.openaiStt?.token || "";
          const baseUrl =
            String(partial.openaiStt.baseUrl || "").trim() ||
            cachedConfig.openaiStt?.baseUrl ||
            DEFAULT_OPENAI_BASE_URL;
          if (!token) {
            return {
              ok: false as const,
              error:
                "openaiStt: API token is required when not reusing LLM key",
            };
          }
          try {
            new URL(baseUrl);
          } catch {
            return {
              ok: false as const,
              error: "openaiStt baseUrl is not a valid URL",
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

    cachedConfig = next;
    try {
      saveConfig(cachedConfig);
    } catch (err) {
      return {
        ok: false as const,
        error: `failed to persist: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    return { ok: true as const, status: maskedConfig(cachedConfig) };
  });

  ipcMain.handle("byok:clear", () => {
    cachedConfig = {};
    try {
      const file = BYOK_FILE();
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
    try {
      const keyFile = KEY_FILE();
      if (fs.existsSync(keyFile)) fs.unlinkSync(keyFile);
    } catch {
      /* ignore */
    }
    return { ok: true as const };
  });

  ipcMain.handle("byok:chat-abort", (_e, streamId: string) => {
    const entry = activeStreams.get(streamId);
    if (entry) {
      entry.controller.abort();
      activeStreams.delete(streamId);
    }
    return { ok: true as const };
  });

  ipcMain.handle(
    "byok:chat-stream",
    async (event, args: ChatStreamPayload) => {
      const streamId = String(args?.streamId || "").trim();
      const baseUrl = String(args?.baseUrl || "").trim();
      const apiKey = String(args?.apiKey || "").trim();
      const model = String(args?.model || "").trim();
      const messages = Array.isArray(args?.messages) ? args.messages : [];
      const maxTokens = args?.maxTokens;
      const reasoningEffort = args?.reasoningEffort;

      if (!streamId || !apiKey || !model || !validateHttpUrl(baseUrl)) {
        return {
          ok: false as const,
          error: "Invalid LLM configuration.",
          aborted: false,
        };
      }

      ensureSenderCleanup(event.sender);
      const controller = new AbortController();
      activeStreams.set(streamId, {
        controller,
        webContentsId: event.sender.id,
      });

      const sendChunk = (chunk: {
        streamId: string;
        delta?: string;
        done?: boolean;
        error?: string;
      }) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send("byok:chat-chunk", chunk);
        }
      };

      const url = joinOpenAiUrl(baseUrl, "/chat/completions");
      const openRouter = isOpenRouterHost(baseUrl);

      const buildBody = (
        tokenField: "max_completion_tokens" | "max_tokens" | null,
      ): Record<string, unknown> => {
        const b: Record<string, unknown> = { model, messages, stream: true };
        if (tokenField && typeof maxTokens === "number" && maxTokens > 0) {
          b[tokenField] = maxTokens;
        }
        if (reasoningEffort && reasoningEffort !== "off") {
          b.reasoning_effort = reasoningEffort;
          if (openRouter) {
            b.reasoning = { effort: reasoningEffort };
          }
        }
        return b;
      };

      const post = (body: Record<string, unknown>) =>
        fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

      try {
        let res = await post(buildBody("max_completion_tokens"));
        if (
          res.status === 400 &&
          typeof maxTokens === "number" &&
          maxTokens > 0
        ) {
          let errText = "";
          try {
            errText = await res.text();
          } catch {
            /* ignore */
          }
          const lower = errText.toLowerCase();
          if (
            lower.includes("max_completion_tokens") ||
            lower.includes("max_tokens")
          ) {
            res = await post(buildBody("max_tokens"));
            if (res.status === 400) {
              try {
                errText = await res.text();
              } catch {
                /* ignore */
              }
              if (errText.toLowerCase().includes("max")) {
                res = await post(buildBody(null));
              } else {
                const msg = formatProviderHttpError(res.status, errText);
                sendChunk({ streamId, done: true, error: msg });
                return { ok: false as const, error: msg, aborted: false };
              }
            }
          } else {
            const msg = formatProviderHttpError(res.status, errText);
            sendChunk({ streamId, done: true, error: msg });
            return { ok: false as const, error: msg, aborted: false };
          }
        }

        if (!res.ok || !res.body) {
          let text = "";
          try {
            text = await res.text();
          } catch {
            /* ignore */
          }
          const msg = formatProviderHttpError(res.status, text);
          sendChunk({ streamId, done: true, error: msg });
          return { ok: false as const, error: msg, aborted: false };
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
          if (buffer.length > SSE_BUFFER_MAX) {
            throw new Error("SSE buffer overflow");
          }

          let sepIdx: number;
          while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
            const eventStr = buffer.slice(0, sepIdx);
            buffer = buffer.slice(sepIdx + 2);
            if (!eventStr.trim()) continue;

            const lines = eventStr.split("\n");
            const dataLines = lines
              .filter((l) => l.startsWith("data:"))
              .map((l) => l.slice(5).replace(/^ /, ""));
            if (dataLines.length === 0) continue;
            const data = dataLines.join("\n");
            if (data === "[DONE]") {
              sendChunk({ streamId, done: true });
              return { ok: true as const };
            }
            try {
              const parsed = JSON.parse(data);
              const delta =
                parsed?.choices?.[0]?.delta?.content ??
                parsed?.choices?.[0]?.message?.content ??
                "";
              if (typeof delta === "string" && delta.length > 0) {
                sendChunk({ streamId, delta });
              }
            } catch {
              /* ignore non-JSON SSE keepalives */
            }
          }
        }

        sendChunk({ streamId, done: true });
        return { ok: true as const };
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return { ok: false as const, error: "Aborted", aborted: true };
        }
        const msg = scrubSecrets(
          err instanceof Error ? err.message : String(err),
        );
        sendChunk({ streamId, done: true, error: msg });
        return { ok: false as const, error: msg, aborted: false };
      } finally {
        activeStreams.delete(streamId);
      }
    },
  );

  ipcMain.handle("byok:test-llm", async (_e, args: TestLlmPayload) => {
    const baseUrl = String(args?.baseUrl || "").trim();
    const apiKey = String(args?.apiKey || "").trim();
    const model = String(args?.model || "").trim();

    if (!apiKey || !model || !validateHttpUrl(baseUrl)) {
      return {
        ok: false,
        message: "Base URL, API key, and model name are required.",
      };
    }

    const url = joinOpenAiUrl(baseUrl, "/chat/completions");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TEST_LLM_TIMEOUT_MS);
    const t0 = Date.now();

    const post = (includeMaxTokens: boolean) =>
      fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "Reply with ok" }],
          ...(includeMaxTokens ? { max_completion_tokens: 16 } : {}),
          stream: false,
        }),
        signal: controller.signal,
      });

    try {
      let res = await post(true);
      if (res.status === 400) {
        let bodyText = "";
        try {
          bodyText = await res.text();
        } catch {
          /* ignore */
        }
        if (bodyText.toLowerCase().includes("max_completion_tokens")) {
          res = await post(false);
        } else {
          const latencyMs = Math.max(0, Date.now() - t0);
          return {
            ok: false,
            status: res.status,
            latencyMs,
            message: formatProviderHttpError(res.status, bodyText),
          };
        }
      }

      const latencyMs = Math.max(0, Date.now() - t0);
      if (res.ok) {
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
        message: formatProviderHttpError(res.status, bodyText),
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - t0);
      if (controller.signal.aborted) {
        return {
          ok: false,
          latencyMs,
          message: "Connection test timed out after 15s.",
        };
      }
      const msg = scrubSecrets(
        err instanceof Error ? err.message : String(err),
      );
      return {
        ok: false,
        latencyMs,
        message: msg || "Failed to reach LLM provider.",
      };
    } finally {
      clearTimeout(timer);
    }
  });

  ipcMain.handle(
    "byok:transcribe-audio",
    async (_e, args: TranscribeAudioPayload) => {
      const baseUrl = String(args?.baseUrl || "").trim();
      const apiKey = String(args?.apiKey || "").trim();
      const model = String(args?.model || "").trim();
      const language = args?.language ? String(args.language).trim() : "";
      const mimeType = String(args?.mimeType || "audio/webm").trim();
      const fileName = String(args?.fileName || "audio.webm").trim();

      if (!apiKey || !model || !validateHttpUrl(baseUrl)) {
        throw new Error("Invalid STT configuration.");
      }

      const rawBytes = args?.audioBytes;
      const view =
        rawBytes instanceof Uint8Array
          ? rawBytes
          : new Uint8Array(rawBytes ?? new ArrayBuffer(0));
      const copy = new Uint8Array(view.byteLength);
      copy.set(view);
      const blob = new Blob([copy], { type: mimeType || "audio/webm" });

      const form = new FormData();
      form.append("file", blob, fileName || "audio.webm");
      form.append("model", model);
      if (language) {
        form.append("language", language);
      }

      const url = joinOpenAiUrl(baseUrl, "/audio/transcriptions");
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: form,
      });

      if (!res.ok) {
        let detail = "";
        try {
          detail = await res.text();
        } catch {
          /* ignore */
        }
        const clean = scrubSecrets(detail).trim().slice(0, 180);
        if (res.status === 401 || res.status === 403) {
          throw new Error(
            `Transcription API rejected your key (HTTP ${res.status}). Check Settings.`,
          );
        }
        throw new Error(
          clean
            ? `Transcription error (HTTP ${res.status}): ${clean}`
            : `Transcription error (HTTP ${res.status}).`,
        );
      }

      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const data = (await res.json()) as { text?: string };
        return {
          text: typeof data.text === "string" ? data.text.trim() : "",
        };
      }
      const text = await res.text();
      return { text: text.trim() };
    },
  );
}
