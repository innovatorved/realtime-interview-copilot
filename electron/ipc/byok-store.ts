import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { app, safeStorage } from "electron";

import type { ByokRuntime, ByokSetPayload, ByokStatus } from "../types";

const { DEFAULT_OPENAI_BASE_URL, buildMaskedByokStatus, mergeByokPartial } =
  require("../../lib/byok-shared.mjs") as {
    DEFAULT_OPENAI_BASE_URL: string;
    buildMaskedByokStatus: (
      cfg: ByokRuntime,
      encryptionAvailable: boolean,
    ) => ByokStatus;
    mergeByokPartial: (
      current: ByokRuntime,
      partial: unknown,
    ) => { ok: true; next: ByokRuntime } | { ok: false; error: string };
  };

export const ELECTRON_STORED_TOKEN_SENTINEL = "__electron_stored__";

const SAFE_KEY_PREFIX = "SAFE1:";
// macOS Keychain binds ACL trust to an Apple Developer ID code signature;
// unsigned / ad-hoc macOS builds prompt for the user's login password on
// launch or after every rebuild. Keep AES-256-GCM + scrypt with a 0o600
// user-only key file on macOS while keeping OS Keychain (DPAPI) on Windows.
const USE_OS_KEYCHAIN = process.platform !== "darwin";
const BYOK_FILE = () => path.join(app.getPath("userData"), "byok.enc");
const KEY_FILE = () => path.join(app.getPath("userData"), "byok.key");

let cachedConfig: ByokRuntime = {};
let cachedDerivedKey: Buffer | null = null;
let inflightDeriveKey: Promise<Buffer> | null = null;
let configWriteQueue: Promise<unknown> = Promise.resolve();
let initPromise: Promise<void> | null = null;
let configMutated = false;

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = configWriteQueue.then(fn, fn);
  configWriteQueue = next.catch(() => undefined);
  return next;
}

/** Stable machine salt independent of DHCP/VPN hostname changes. */
function stableMachineSalt(): Buffer {
  const parts = [os.platform(), os.arch(), os.userInfo().username];
  return crypto.createHash("sha256").update(parts.join("|")).digest();
}

/** Legacy salt (included `os.hostname()`) kept solely to migrate existing `byok.enc` files. */
function legacyMachineSalt(): Buffer {
  const parts = [
    os.hostname(),
    os.platform(),
    os.arch(),
    os.userInfo().username,
  ];
  return crypto.createHash("sha256").update(parts.join("|")).digest();
}

async function writeMasterSecret(file: string, secret: Buffer): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  if (USE_OS_KEYCHAIN && (await safeStorage.isAsyncEncryptionAvailable())) {
    const encrypted = await safeStorage.encryptStringAsync(
      secret.toString("base64"),
    );
    const payload = `${SAFE_KEY_PREFIX}${encrypted.toString("base64")}`;
    await fs.promises.writeFile(tmp, payload, {
      encoding: "utf8",
      mode: 0o600,
    });
  } else {
    await fs.promises.writeFile(tmp, secret, { mode: 0o600 });
  }
  await fs.promises.rename(tmp, file);
}

async function loadOrCreateSecret(): Promise<Buffer> {
  const file = KEY_FILE();
  let raw: Buffer | null = null;
  try {
    raw = await fs.promises.readFile(file);
  } catch (err) {
    if (!isEnoent(err)) throw err;
  }
  if (raw !== null) {
    const asUtf8 = raw.toString("utf8");
    if (asUtf8.startsWith(SAFE_KEY_PREFIX)) {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) {
        throw new Error(
          "OS keychain unavailable to decrypt SAFE1 key file; refusing to overwrite",
        );
      }
      const payloadB64 = asUtf8.slice(SAFE_KEY_PREFIX.length);
      const { result: decryptedB64, shouldReEncrypt } =
        await safeStorage.decryptStringAsync(Buffer.from(payloadB64, "base64"));
      const secret = Buffer.from(decryptedB64, "base64");
      if (secret.length >= 32) {
        // On macOS, migrate legacy SAFE1 key to a 0o600 local key file once so
        // unsigned builds never trigger the Keychain password prompt again.
        if (!USE_OS_KEYCHAIN || shouldReEncrypt) {
          try {
            await writeMasterSecret(file, secret);
          } catch (reEncryptErr) {
            console.error(
              "[byok] key migration failed:",
              reEncryptErr instanceof Error
                ? reEncryptErr.message
                : reEncryptErr,
            );
          }
        }
        return secret;
      }
      throw new Error("Decrypted SAFE1 key is invalid; refusing to overwrite");
    }
    if (raw.length >= 32) {
      if (USE_OS_KEYCHAIN && (await safeStorage.isAsyncEncryptionAvailable())) {
        try {
          await writeMasterSecret(file, raw);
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
  const secret = crypto.randomBytes(32);
  await writeMasterSecret(file, secret);
  return secret;
}

function scryptAsync(
  secret: Buffer,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function deriveKeyWithSalt(salt: Buffer): Promise<Buffer> {
  const secret = await loadOrCreateSecret();
  return scryptAsync(secret, salt, 32, { N: 1 << 14, r: 8, p: 1 });
}

async function deriveKey(): Promise<Buffer> {
  if (cachedDerivedKey) return cachedDerivedKey;
  if (inflightDeriveKey) return inflightDeriveKey;
  inflightDeriveKey = (async () => {
    const derived = await deriveKeyWithSalt(stableMachineSalt());
    cachedDerivedKey = derived;
    return derived;
  })().finally(() => {
    inflightDeriveKey = null;
  });
  return inflightDeriveKey;
}

async function encryptJson(obj: unknown): Promise<Buffer> {
  const key = await deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj), "utf-8");
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from("BYK1"), Buffer.from([1]), iv, tag, enc]);
}

function decryptWithKey(buf: Buffer, key: Buffer): unknown {
  const iv = buf.subarray(5, 17);
  const tag = buf.subarray(17, 33);
  const ct = buf.subarray(33);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(dec.toString("utf-8"));
}

async function decryptJson(
  buf: Buffer,
): Promise<{ data: unknown; migratedFromLegacy: boolean }> {
  if (buf.length < 4 + 1 + 12 + 16) throw new Error("ciphertext too short");
  const magic = buf.subarray(0, 4).toString("ascii");
  if (magic !== "BYK1") throw new Error("bad magic");
  if (buf[4] !== 1) throw new Error("unsupported cipher version");

  const stableKey = await deriveKey();
  try {
    return { data: decryptWithKey(buf, stableKey), migratedFromLegacy: false };
  } catch {
    // Fallback for existing `byok.enc` files encrypted with the legacy hostname salt.
    const legacyKey = await deriveKeyWithSalt(legacyMachineSalt());
    return { data: decryptWithKey(buf, legacyKey), migratedFromLegacy: true };
  }
}

async function saveConfig(cfg: ByokRuntime): Promise<void> {
  const file = BYOK_FILE();
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const buf = await encryptJson(cfg);
  const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fs.promises.writeFile(tmp, buf, { mode: 0o600 });
  await fs.promises.rename(tmp, file);
}

async function loadConfig(): Promise<{
  cfg: ByokRuntime;
  migratedFromLegacy: boolean;
}> {
  try {
    const file = BYOK_FILE();
    let raw: Buffer;
    try {
      raw = await fs.promises.readFile(file);
    } catch (err) {
      if (isEnoent(err)) return { cfg: {}, migratedFromLegacy: false };
      throw err;
    }
    const { data, migratedFromLegacy } = await decryptJson(raw);
    const cfg = (data && typeof data === "object" ? data : {}) as ByokRuntime;
    return { cfg, migratedFromLegacy };
  } catch (err) {
    console.error(
      "[byok] load failed:",
      err instanceof Error ? err.message : err,
    );
    return { cfg: {}, migratedFromLegacy: false };
  }
}

export function initByokConfig(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const { cfg, migratedFromLegacy } = await loadConfig();
      await runSerialized(async () => {
        if (!configMutated) {
          cachedConfig = cfg;
        }
      });
      if (migratedFromLegacy) {
        // Transparently re-encrypt with the hostname-independent stable salt,
        // serialized so it can never overwrite a newer set or clear.
        void runSerialized(async () => {
          if (!configMutated) {
            await saveConfig(cfg);
          }
        }).catch((err) =>
          console.error(
            "[byok] legacy salt migration re-encrypt failed:",
            err instanceof Error ? err.message : err,
          ),
        );
      }
    })();
  }
  return initPromise;
}

export function ensureByokConfigLoaded(): Promise<void> {
  return initByokConfig();
}

export function getCachedByokConfig(): ByokRuntime {
  return cachedConfig;
}

export async function getMaskedByokStatus(): Promise<ByokStatus> {
  await ensureByokConfigLoaded();
  const keychainActive =
    USE_OS_KEYCHAIN && (await safeStorage.isAsyncEncryptionAvailable());
  return buildMaskedByokStatus(cachedConfig, keychainActive);
}

export interface StoredProviderEndpoint {
  token: string;
  baseUrl: string;
}

export function resolveStoredLlmConfig(): StoredProviderEndpoint | null {
  const token = cachedConfig.openai?.token?.trim() || "";
  const baseUrl = cachedConfig.openai?.baseUrl?.trim() || "";
  return token && baseUrl ? { token, baseUrl } : null;
}

export function resolveStoredLlmConfigById(
  providerId?: string,
): StoredProviderEndpoint | null {
  const id = typeof providerId === "string" ? providerId.trim() : "";
  if (id) {
    if (Array.isArray(cachedConfig.llmProviders)) {
      const found = cachedConfig.llmProviders.find((p) => p.id === id);
      const token = found?.token?.trim() || "";
      const baseUrl = found?.baseUrl?.trim() || "";
      return token && baseUrl ? { token, baseUrl } : null;
    }
    // Legacy single-provider config has no `llmProviders` array; only "default" maps to `openai`.
    return id === "default" ? resolveStoredLlmConfig() : null;
  }
  return resolveStoredLlmConfig();
}

export function resolveStoredDeepgramConfig(): StoredProviderEndpoint | null {
  const token = cachedConfig.deepgram?.token?.trim() || "";
  if (!token) return null;
  const baseUrl = cachedConfig.deepgram?.baseUrl?.trim() || "";
  return { token, baseUrl };
}

export function resolveStoredOpenAiSttConfig(): StoredProviderEndpoint | null {
  const stt = cachedConfig.openaiStt;
  const useLlmKey = stt ? stt.useLlmKey : true;
  const token =
    (useLlmKey ? cachedConfig.openai?.token : stt?.token)?.trim() || "";
  if (!token) return null;
  const baseUrl =
    (useLlmKey ? cachedConfig.openai?.baseUrl : stt?.baseUrl)?.trim() ||
    (useLlmKey ? "" : DEFAULT_OPENAI_BASE_URL);
  return baseUrl ? { token, baseUrl } : null;
}

export function resolveStoredLlmToken(): string {
  return resolveStoredLlmConfig()?.token || "";
}

export function resolveStoredLlmTokenById(providerId?: string): string {
  return resolveStoredLlmConfigById(providerId)?.token || "";
}

export function resolveStoredDeepgramToken(): string {
  return resolveStoredDeepgramConfig()?.token || "";
}

export function resolveStoredOpenAiSttToken(): string {
  return resolveStoredOpenAiSttConfig()?.token || "";
}

export async function setByokConfig(
  partial: ByokSetPayload,
): Promise<{ ok: true; status: ByokStatus } | { ok: false; error: string }> {
  await ensureByokConfigLoaded();
  return runSerialized(async () => {
    const merged = mergeByokPartial(cachedConfig, partial);
    if (!merged.ok) {
      return { ok: false as const, error: merged.error };
    }
    const { next } = merged;
    try {
      await saveConfig(next);
    } catch (err) {
      return {
        ok: false as const,
        error: `failed to persist: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    configMutated = true;
    cachedConfig = next;
    return { ok: true as const, status: await getMaskedByokStatus() };
  });
}

export async function clearByokConfig(): Promise<{ ok: true }> {
  await ensureByokConfigLoaded();
  return runSerialized(async () => {
    configMutated = true;
    cachedConfig = {};
    cachedDerivedKey = null;
    inflightDeriveKey = null;
    try {
      await fs.promises.unlink(BYOK_FILE());
    } catch (err) {
      if (!isEnoent(err)) {
        /* ignore */
      }
    }
    try {
      await fs.promises.unlink(KEY_FILE());
    } catch (err) {
      if (!isEnoent(err)) {
        /* ignore */
      }
    }
    return { ok: true as const };
  });
}

/** @internal Reset module-level cache state between unit tests. */
export function _resetByokStoreForTests(): void {
  cachedConfig = {};
  cachedDerivedKey = null;
  inflightDeriveKey = null;
  configWriteQueue = Promise.resolve();
  initPromise = null;
  configMutated = false;
}
