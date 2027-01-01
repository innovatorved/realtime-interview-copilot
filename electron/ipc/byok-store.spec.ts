import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "bun:test";

let currentUserDataDir = "";
let mockEncryptionAvailable = false;
let mockDecryptDelayMs = 0;
let decryptCallCount = 0;

mock.module("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name === "userData") return currentUserDataDir;
      return currentUserDataDir;
    },
  },
  desktopCapturer: {
    getSources: async () => [],
  },
  ipcMain: {
    handle: () => {},
    on: () => {},
  },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => mockEncryptionAvailable,
    encryptStringAsync: async (plain: string) =>
      Buffer.from(`ENC:${plain}`, "utf8"),
    decryptStringAsync: async (buf: Buffer) => {
      decryptCallCount += 1;
      if (mockDecryptDelayMs > 0) {
        await new Promise((r) => setTimeout(r, mockDecryptDelayMs));
      }
      const text = buf.toString("utf8");
      if (!text.startsWith("ENC:")) {
        throw new Error("corrupt mock safeStorage payload");
      }
      return { result: text.slice(4), shouldReEncrypt: false };
    },
  },
  shell: {
    openExternal: async () => {},
  },
}));

const store = await import("./byok-store");

function stableMachineSalt(): Buffer {
  const parts = [os.platform(), os.arch(), os.userInfo().username];
  return crypto.createHash("sha256").update(parts.join("|")).digest();
}

function legacyMachineSalt(): Buffer {
  const parts = [
    os.hostname(),
    os.platform(),
    os.arch(),
    os.userInfo().username,
  ];
  return crypto.createHash("sha256").update(parts.join("|")).digest();
}

function encryptPayloadWithSalt(
  secret: Buffer,
  salt: Buffer,
  obj: unknown,
): Buffer {
  const key = crypto.scryptSync(secret, salt, 32, { N: 1 << 14, r: 8, p: 1 });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj), "utf8");
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from("BYK1"), Buffer.from([1]), iv, tag, enc]);
}

function decryptPayloadWithSalt(
  buf: Buffer,
  secret: Buffer,
  salt: Buffer,
): unknown {
  const key = crypto.scryptSync(secret, salt, 32, { N: 1 << 14, r: 8, p: 1 });
  const iv = buf.subarray(5, 17);
  const tag = buf.subarray(17, 33);
  const ct = buf.subarray(33);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(dec.toString("utf8"));
}

async function seedEncryptedConfig(
  dir: string,
  payload: unknown,
  opts: { legacySalt?: boolean; useSafe1Key?: boolean } = {},
): Promise<Buffer> {
  const secret = crypto.randomBytes(32);
  const keyFile = path.join(dir, "byok.key");
  if (opts.useSafe1Key) {
    const encrypted = Buffer.from(`ENC:${secret.toString("base64")}`, "utf8");
    await fs.promises.writeFile(
      keyFile,
      `SAFE1:${encrypted.toString("base64")}`,
      { encoding: "utf8", mode: 0o600 },
    );
  } else {
    await fs.promises.writeFile(keyFile, secret, { mode: 0o600 });
  }
  const salt = opts.legacySalt ? legacyMachineSalt() : stableMachineSalt();
  const encBuf = encryptPayloadWithSalt(secret, salt, payload);
  await fs.promises.writeFile(path.join(dir, "byok.enc"), encBuf, {
    mode: 0o600,
  });
  return secret;
}

describe("byok-store async I/O and readiness gating", () => {
  beforeEach(async () => {
    currentUserDataDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "byok-store-test-"),
    );
    mockEncryptionAvailable = false;
    mockDecryptDelayMs = 0;
    decryptCallCount = 0;
    store._resetByokStoreForTests();
  });

  afterEach(async () => {
    store._resetByokStoreForTests();
    if (currentUserDataDir) {
      await fs.promises.rm(currentUserDataDir, {
        recursive: true,
        force: true,
      });
    }
  });

  it("handles missing byok.enc and byok.key cleanly without logging an error", async () => {
    const errors: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      await store.initByokConfig();
      const status = await store.getMaskedByokStatus();
      assert.equal(status.openai, null);
      assert.equal(status.deepgram, null);
      assert.equal(store.resolveStoredLlmToken(), "");
      assert.equal(store.resolveStoredDeepgramToken(), "");
      assert.equal(errors.length, 0);
    } finally {
      console.error = origError;
    }
  });

  it("shares one idempotent load across concurrent IPC calls during in-flight initByokConfig()", async () => {
    mockEncryptionAvailable = true;
    mockDecryptDelayMs = 40;
    await seedEncryptedConfig(
      currentUserDataDir,
      {
        sttProvider: "deepgram",
        deepgram: {
          token: "dg_live_secret_9876",
          baseUrl: "wss://api.deepgram.com/v1/listen",
        },
        openai: {
          token: "sk-live-secret-1234",
          baseUrl: "https://api.openai.com/v1",
          modelName: "gpt-4o-mini",
        },
      },
      { useSafe1Key: true },
    );

    // Fire startup init without awaiting, then immediately invoke concurrent readers.
    const pInit = store.initByokConfig();
    const [status1, status2, tokenAfterGate] = await Promise.all([
      store.getMaskedByokStatus(),
      store.getMaskedByokStatus(),
      store.ensureByokConfigLoaded().then(() => ({
        llm: store.resolveStoredLlmToken(),
        dg: store.resolveStoredDeepgramToken(),
      })),
    ]);
    await pInit;

    assert.equal(status1.openai?.tokenLast4, "1234");
    assert.equal(status2.deepgram?.tokenLast4, "9876");
    assert.equal(tokenAfterGate.llm, "sk-live-secret-1234");
    assert.equal(tokenAfterGate.dg, "dg_live_secret_9876");
    // Only a single keychain decrypt should have occurred for the shared load.
    assert.equal(decryptCallCount, 1);
  });

  it("serializes setByokConfig during in-flight initByokConfig() without losing existing keys", async () => {
    mockEncryptionAvailable = true;
    mockDecryptDelayMs = 40;
    await seedEncryptedConfig(
      currentUserDataDir,
      {
        sttProvider: "deepgram",
        deepgram: {
          token: "dg_existing_4321",
          baseUrl: "wss://api.deepgram.com/v1/listen",
        },
      },
      { useSafe1Key: true },
    );

    const pInit = store.initByokConfig();
    const setRes = await store.setByokConfig({
      openai: {
        token: "sk-added-during-init-5678",
        baseUrl: "https://api.openai.com/v1",
        modelName: "gpt-4o",
      },
    });
    await pInit;

    assert.equal(setRes.ok, true);
    if (setRes.ok) {
      assert.equal(setRes.status.deepgram?.tokenLast4, "4321");
      assert.equal(setRes.status.openai?.tokenLast4, "5678");
    }
    assert.equal(store.resolveStoredDeepgramToken(), "dg_existing_4321");
    assert.equal(store.resolveStoredLlmToken(), "sk-added-during-init-5678");
  });

  it("prevents an in-flight initByokConfig() from restoring keys after clearByokConfig()", async () => {
    mockEncryptionAvailable = true;
    mockDecryptDelayMs = 40;
    await seedEncryptedConfig(
      currentUserDataDir,
      {
        openai: {
          token: "sk-should-be-cleared-9999",
          baseUrl: "https://api.openai.com/v1",
          modelName: "gpt-4o-mini",
        },
      },
      { useSafe1Key: true },
    );

    const pInit = store.initByokConfig();
    const clearRes = await store.clearByokConfig();
    await pInit;

    assert.deepEqual(clearRes, { ok: true });
    const status = await store.getMaskedByokStatus();
    assert.equal(status.openai, null);
    assert.equal(store.resolveStoredLlmToken(), "");

    await assert.rejects(
      fs.promises.access(path.join(currentUserDataDir, "byok.enc")),
    );
    await assert.rejects(
      fs.promises.access(path.join(currentUserDataDir, "byok.key")),
    );
  });

  it("decrypts legacy hostname-salt byok.enc and transparently re-encrypts with stable salt", async () => {
    const secret = await seedEncryptedConfig(
      currentUserDataDir,
      {
        openai: {
          token: "sk-legacy-migrated-7777",
          baseUrl: "https://api.openai.com/v1",
          modelName: "gpt-4o-mini",
        },
      },
      { legacySalt: true },
    );

    await store.initByokConfig();
    const status = await store.getMaskedByokStatus();
    assert.equal(status.openai?.tokenLast4, "7777");
    assert.equal(store.resolveStoredLlmToken(), "sk-legacy-migrated-7777");

    // Wait briefly for the serialized background migration re-encrypt to finish.
    let migratedData: unknown = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const onDisk = await fs.promises.readFile(
          path.join(currentUserDataDir, "byok.enc"),
        );
        migratedData = decryptPayloadWithSalt(
          onDisk,
          secret,
          stableMachineSalt(),
        );
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    assert.ok(
      migratedData && typeof migratedData === "object",
      "Expected byok.enc to be re-encrypted with the stable machine salt",
    );
    assert.equal(
      (migratedData as { openai?: { token?: string } }).openai?.token,
      "sk-legacy-migrated-7777",
    );
  });
});
