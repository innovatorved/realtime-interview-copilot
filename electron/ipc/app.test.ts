import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { beforeEach, describe, it } from "node:test";

import { KNOWN_BILLING_LINKS } from "../../lib/usage-cost";

const { mock } = (await import("bun:test" as string)) as {
  mock: {
    module: (specifier: string, factory: () => Record<string, unknown>) => void;
  };
};

let mockIsPackaged = true;
const openedUrls: string[] = [];

class MockAutoUpdater extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  async checkForUpdates(): Promise<void> {}
  quitAndInstall(): void {}
}

const mockAutoUpdater = new MockAutoUpdater();

function installMocks() {
  mock.module("electron", () => ({
    app: {
      get isPackaged() {
        return mockIsPackaged;
      },
      getVersion: () => "0.31.0",
      getPath: () => "/tmp",
      relaunch: () => {},
      exit: () => {},
    },
    BrowserWindow: {
      getAllWindows: () => [],
    },
    desktopCapturer: {
      getSources: async () => [],
    },
    dialog: {
      showMessageBox: async () => ({ response: 0, checkboxChecked: false }),
    },
    ipcMain: {
      handle: () => {},
      on: () => {},
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
      isAsyncEncryptionAvailable: async () => false,
      encryptStringAsync: async (s: string) => Buffer.from(s, "utf8"),
      decryptStringAsync: async (b: Buffer) => ({
        result: b.toString("utf8"),
        shouldReEncrypt: false,
      }),
    },
    shell: {
      openExternal: async (url: string) => {
        openedUrls.push(url);
      },
    },
  }));

  mock.module("electron-updater", () => ({
    autoUpdater: mockAutoUpdater,
  }));
}

installMocks();

const { openSafeExternalUrl } = await import("./app");

describe("electron/ipc/app openSafeExternalUrl", () => {
  beforeEach(() => {
    installMocks();
    mockIsPackaged = true;
    openedUrls.length = 0;
  });

  it("opens every provider billing URL in KNOWN_BILLING_LINKS", async () => {
    const billingEntries = Object.values(KNOWN_BILLING_LINKS);
    assert.ok(billingEntries.length > 0);

    for (const entry of billingEntries) {
      openedUrls.length = 0;
      const result = await openSafeExternalUrl(entry.url);
      assert.equal(result, true, `expected ${entry.url} to be allowed`);
      assert.deepEqual(openedUrls, [new URL(entry.url).toString()]);
    }
  });

  it("opens existing allowed HTTPS hosts", async () => {
    const existingUrls = [
      "https://github.com/innovatorved/realtime-interview-copilot",
      "https://sso.vedgupta.in/login",
      "https://realtime-worker-api-prod.vedgupta.in/health",
      "https://copilot.vedgupta.in/",
      "https://admin.copilot.vedgupta.in/",
    ];

    for (const url of existingUrls) {
      openedUrls.length = 0;
      const result = await openSafeExternalUrl(url);
      assert.equal(result, true, `expected ${url} to be allowed`);
      assert.deepEqual(openedUrls, [new URL(url).toString()]);
    }
  });

  it("normalizes uppercase hostnames", async () => {
    const result = await openSafeExternalUrl(
      "HTTPS://PLATFORM.OPENAI.COM/settings/organization/billing/overview",
    );
    assert.equal(result, true);
    assert.deepEqual(openedUrls, [
      "https://platform.openai.com/settings/organization/billing/overview",
    ]);
  });

  it("rejects http: billing URLs without calling shell.openExternal", async () => {
    for (const entry of Object.values(KNOWN_BILLING_LINKS)) {
      const httpUrl = entry.url.replace(/^https:/, "http:");
      const result = await openSafeExternalUrl(httpUrl);
      assert.equal(result, false, `expected ${httpUrl} to be rejected`);
    }
    assert.deepEqual(openedUrls, []);
  });

  it("rejects unknown HTTPS hosts without calling shell.openExternal", async () => {
    const unknownUrls = [
      "https://example.com/",
      "https://evil.test/billing",
      "https://openai.com/",
      "https://google.com/",
    ];

    for (const url of unknownUrls) {
      const result = await openSafeExternalUrl(url);
      assert.equal(result, false, `expected ${url} to be rejected`);
    }
    assert.deepEqual(openedUrls, []);
  });

  it("rejects lookalike subdomains and suffix hosts", async () => {
    const lookalikeUrls = [
      "https://platform.openai.com.evil.com/billing",
      "https://sub.platform.openai.com/billing",
      "https://evil-platform.openai.com/billing",
      "https://console.deepgram.com.attacker.io/",
      "https://openrouter.ai.evil.com/settings/credits",
      "https://console.groq.com.evil.com/settings/billing",
      "https://aistudio.google.com.evil.com/apikey",
    ];

    for (const url of lookalikeUrls) {
      const result = await openSafeExternalUrl(url);
      assert.equal(result, false, `expected ${url} to be rejected`);
    }
    assert.deepEqual(openedUrls, []);
  });

  it("rejects non-HTTP schemes", async () => {
    const nonHttpUrls = [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "mailto:contact@vedgupta.in",
      "ftp://platform.openai.com/file",
      "realtime-copilot://auth-callback",
    ];

    for (const url of nonHttpUrls) {
      const result = await openSafeExternalUrl(url);
      assert.equal(result, false, `expected ${url} to be rejected`);
    }
    assert.deepEqual(openedUrls, []);
  });

  it("rejects malformed strings", async () => {
    const malformed = ["", "   ", "not-a-url", "https://", "://missing-scheme"];

    for (const value of malformed) {
      const result = await openSafeExternalUrl(value);
      assert.equal(result, false, `expected ${JSON.stringify(value)} to fail`);
    }
    assert.deepEqual(openedUrls, []);
  });

  it("rejects non-string inputs", async () => {
    const nonStrings: unknown[] = [null, undefined, 123, true, {}, []];

    for (const value of nonStrings) {
      const result = await openSafeExternalUrl(value);
      assert.equal(result, false);
    }
    assert.deepEqual(openedUrls, []);
  });

  it("restricts DEV_LOCAL_HOSTS to unpackaged development builds", async () => {
    mockIsPackaged = true;
    assert.equal(await openSafeExternalUrl("http://localhost:3000"), false);
    assert.equal(await openSafeExternalUrl("http://127.0.0.1:3000"), false);
    assert.deepEqual(openedUrls, []);

    mockIsPackaged = false;
    assert.equal(await openSafeExternalUrl("http://localhost:3000"), true);
    assert.equal(await openSafeExternalUrl("https://127.0.0.1:3000"), true);
    assert.deepEqual(openedUrls, [
      "http://localhost:3000/",
      "https://127.0.0.1:3000/",
    ]);
  });
});
