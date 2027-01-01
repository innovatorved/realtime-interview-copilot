import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "bun:test";
import type { ByokTestSttArgs, ByokTestSttResult } from "../types";

type IpcHandler = (
  event: unknown,
  args: ByokTestSttArgs,
) => Promise<ByokTestSttResult>;

let currentUserDataDir = "";
const handlers = new Map<string, IpcHandler>();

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
    handle: (channel: string, handler: IpcHandler) => {
      handlers.set(channel, handler);
    },
    on: () => {},
  },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => false,
    encryptStringAsync: async (plain: string) =>
      Buffer.from(`ENC:${plain}`, "utf8"),
    decryptStringAsync: async (buf: Buffer) => ({
      result: buf.toString("utf8").replace(/^ENC:/, ""),
      shouldReEncrypt: false,
    }),
  },
}));

const store = await import("./byok-store");
const { registerByokNetworkIpc } = await import("./byok-network");

function listenOnLoopback(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo | null;
      if (!addr) {
        reject(new Error("Failed to bind loopback server"));
        return;
      }
      resolve(addr.port);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

describe("byok:test-stt redirect handling", () => {
  beforeEach(async () => {
    currentUserDataDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "byok-network-test-"),
    );
    handlers.clear();
    store._resetByokStoreForTests();
    registerByokNetworkIpc();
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

  it("rejects HTTP 302 redirects for both OpenAI and Deepgram STT tests without contacting the redirect target", async () => {
    let targetHits = 0;
    const redirectorPaths: string[] = [];

    const targetServer = http.createServer((_req, res) => {
      targetHits += 1;
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("CANARY_REDIRECT_FOLLOWED_OK");
    });

    let targetPort = 0;
    const redirectorServer = http.createServer((req, res) => {
      redirectorPaths.push(req.url ?? "");
      res.writeHead(302, {
        Location: `http://127.0.0.1:${targetPort}/internal-canary`,
      });
      res.end();
    });

    try {
      targetPort = await listenOnLoopback(targetServer);
      const redirectorPort = await listenOnLoopback(redirectorServer);

      const testStt = handlers.get("byok:test-stt");
      assert.ok(testStt, "byok:test-stt handler should be registered");

      const openaiResult = await testStt(
        {},
        {
          provider: "openai",
          baseUrl: `http://127.0.0.1:${redirectorPort}`,
          apiKey: "dummy-openai-test-key",
        },
      );

      assert.equal(openaiResult.ok, false);
      assert.equal(targetHits, 0);
      assert.equal(typeof openaiResult.latencyMs, "number");
      assert.ok(openaiResult.message.length > 0);
      assert.equal(
        openaiResult.message.includes("CANARY_REDIRECT_FOLLOWED_OK"),
        false,
      );

      const deepgramResult = await testStt(
        {},
        {
          provider: "deepgram",
          baseUrl: `http://127.0.0.1:${redirectorPort}`,
          apiKey: "dummy-deepgram-test-key",
        },
      );

      assert.equal(deepgramResult.ok, false);
      assert.equal(targetHits, 0);
      assert.equal(typeof deepgramResult.latencyMs, "number");
      assert.ok(deepgramResult.message.length > 0);
      assert.equal(
        deepgramResult.message.includes("CANARY_REDIRECT_FOLLOWED_OK"),
        false,
      );

      assert.deepEqual(redirectorPaths, ["/v1/models", "/v1/projects"]);
    } finally {
      await Promise.all([
        closeServer(redirectorServer),
        closeServer(targetServer),
      ]);
    }
  });

  it("succeeds on direct 200 OK responses for OpenAI and Deepgram STT tests", async () => {
    const receivedAuthHeaders: string[] = [];

    const okServer = http.createServer((req, res) => {
      receivedAuthHeaders.push(String(req.headers.authorization ?? ""));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    try {
      const port = await listenOnLoopback(okServer);
      const testStt = handlers.get("byok:test-stt");
      assert.ok(testStt, "byok:test-stt handler should be registered");

      const openaiResult = await testStt(
        {},
        {
          provider: "openai",
          baseUrl: `http://127.0.0.1:${port}`,
          apiKey: "dummy-openai-test-key",
        },
      );
      assert.equal(openaiResult.ok, true);
      assert.equal(openaiResult.status, 200);

      const deepgramResult = await testStt(
        {},
        {
          provider: "deepgram",
          baseUrl: `http://127.0.0.1:${port}`,
          apiKey: "dummy-deepgram-test-key",
        },
      );
      assert.equal(deepgramResult.ok, true);
      assert.equal(deepgramResult.status, 200);

      assert.deepEqual(receivedAuthHeaders, [
        "Bearer dummy-openai-test-key",
        "Token dummy-deepgram-test-key",
      ]);
    } finally {
      await closeServer(okServer);
    }
  });
});
