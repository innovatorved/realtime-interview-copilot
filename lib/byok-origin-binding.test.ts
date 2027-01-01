import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  isLoopbackHost,
  matchesHttpBaseUrl,
  mergeByokPartial,
  normalizeUrlOrigin,
} from "./byok-shared";
import { PROD_ELECTRON_CSP } from "./csp.mjs";

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

interface RecordedRequest {
  method: string;
  url: string;
  authorization: string | undefined;
  upgrade: string | undefined;
  wsProtocol: string | undefined;
}

describe("byok-shared origin normalization and mergeByokPartial", () => {
  it("normalizes origins and matches HTTP base URLs strictly", () => {
    assert.equal(
      normalizeUrlOrigin("https://API.OPENAI.COM:443/v1"),
      "https://api.openai.com",
    );
    assert.equal(
      normalizeUrlOrigin("http://localhost:11434/v1"),
      "http://localhost:11434",
    );
    assert.equal(
      normalizeUrlOrigin("wss://api.deepgram.com:443/v1/listen"),
      "wss://api.deepgram.com",
    );
    assert.equal(isLoopbackHost("localhost"), true);
    assert.equal(isLoopbackHost("127.0.0.1"), true);
    assert.equal(isLoopbackHost("::1"), true);
    assert.equal(isLoopbackHost("api.deepgram.com"), false);

    assert.equal(
      matchesHttpBaseUrl(
        "https://API.OPENAI.COM:443/v1/",
        "https://api.openai.com/v1",
      ),
      true,
    );
    assert.equal(
      matchesHttpBaseUrl(
        "http://127.0.0.1:11434/v1",
        "http://127.0.0.1:11434/v1",
      ),
      true,
    );
    assert.equal(
      matchesHttpBaseUrl(
        "http://127.0.0.1:9999/v1",
        "https://api.openai.com/v1",
      ),
      false,
    );
    assert.equal(
      matchesHttpBaseUrl(
        "https://api.openai.com/v2",
        "https://api.openai.com/v1",
      ),
      false,
    );
    assert.equal(
      matchesHttpBaseUrl(
        "https://user:pass@api.openai.com/v1",
        "https://api.openai.com/v1",
      ),
      false,
    );
  });

  it("forbids reusing existing token when openai.baseUrl origin changes", () => {
    const initial = mergeByokPartial(
      {},
      {
        openai: {
          token: "sk-original-openai-secret",
          baseUrl: "https://api.openai.com/v1",
          modelName: "gpt-4o-mini",
        },
      },
    );
    assert.equal(initial.ok, true);
    if (!initial.ok) return;

    const sameOrigin = mergeByokPartial(initial.next, {
      openai: {
        token: "",
        baseUrl: "https://api.openai.com/v1/",
        modelName: "gpt-4.1-mini",
      },
    });
    assert.equal(sameOrigin.ok, true);
    if (sameOrigin.ok) {
      assert.equal(sameOrigin.next.openai?.token, "sk-original-openai-secret");
      assert.equal(sameOrigin.next.openai?.modelName, "gpt-4.1-mini");
    }

    const changedOriginNoToken = mergeByokPartial(initial.next, {
      openai: {
        token: "",
        baseUrl: "https://evil.example.com/v1",
        modelName: "gpt-4o-mini",
      },
    });
    assert.equal(changedOriginNoToken.ok, false);

    const changedOriginWithToken = mergeByokPartial(initial.next, {
      openai: {
        token: "sk-new-host-secret",
        baseUrl: "https://openrouter.ai/api/v1",
        modelName: "openai/gpt-4o-mini",
      },
    });
    assert.equal(changedOriginWithToken.ok, true);
    if (changedOriginWithToken.ok) {
      assert.equal(
        changedOriginWithToken.next.openai?.token,
        "sk-new-host-secret",
      );
    }
  });

  it("forbids reusing existing token when llmProvider.baseUrl origin changes", () => {
    const initial = mergeByokPartial(
      {},
      {
        llmProvider: {
          id: "prov-1",
          name: "OpenAI",
          token: "sk-provider-secret",
          baseUrl: "https://api.openai.com/v1",
          modelName: "gpt-4o-mini",
          setActive: true,
        },
      },
    );
    assert.equal(initial.ok, true);
    if (!initial.ok) return;

    const changedOriginNoToken = mergeByokPartial(initial.next, {
      llmProvider: {
        id: "prov-1",
        token: "",
        baseUrl: "http://127.0.0.1:11434/v1",
        modelName: "llama3.2",
      },
    });
    assert.equal(changedOriginNoToken.ok, false);

    const changedOriginWithToken = mergeByokPartial(initial.next, {
      llmProvider: {
        id: "prov-1",
        token: "ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        modelName: "llama3.2",
      },
    });
    assert.equal(changedOriginWithToken.ok, true);
  });

  it("forbids reusing existing token when deepgram.baseUrl origin changes", () => {
    const initial = mergeByokPartial(
      {},
      {
        deepgram: {
          token: "dg-secret-token-1234",
          baseUrl: "https://api.deepgram.com",
          model: "nova-3",
        },
      },
    );
    assert.equal(initial.ok, true);
    if (!initial.ok) return;

    const sameOrigin = mergeByokPartial(initial.next, {
      deepgram: {
        token: "",
        baseUrl: "https://api.deepgram.com/",
        model: "nova-2",
      },
    });
    assert.equal(sameOrigin.ok, true);

    const changedOrigin = mergeByokPartial(initial.next, {
      deepgram: {
        token: "",
        baseUrl: "https://evil.example.com",
        model: "nova-3",
      },
    });
    assert.equal(changedOrigin.ok, false);

    const changedOriginWithToken = mergeByokPartial(initial.next, {
      deepgram: {
        token: "dg-eu-secret-5678",
        baseUrl: "https://api.eu.deepgram.com",
        model: "nova-3",
      },
    });
    assert.equal(changedOriginWithToken.ok, true);
  });

  it("forbids reusing existing token when openaiStt.baseUrl origin changes", () => {
    const initial = mergeByokPartial(
      {},
      {
        openaiStt: {
          useLlmKey: false,
          token: "sk-stt-secret-1234",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini-transcribe",
        },
      },
    );
    assert.equal(initial.ok, true);
    if (!initial.ok) return;

    const sameOrigin = mergeByokPartial(initial.next, {
      openaiStt: {
        useLlmKey: false,
        token: "",
        baseUrl: "https://api.openai.com/v1/",
        model: "whisper-1",
      },
    });
    assert.equal(sameOrigin.ok, true);

    const changedOrigin = mergeByokPartial(initial.next, {
      openaiStt: {
        useLlmKey: false,
        token: "",
        baseUrl: "https://evil.example.com/v1",
        model: "whisper-1",
      },
    });
    assert.equal(changedOrigin.ok, false);
  });

  it("keeps PROD_ELECTRON_CSP free of wildcard https: or wss: connect-src", () => {
    const connectSrc =
      PROD_ELECTRON_CSP.split(";")
        .map((d) => d.trim())
        .find((d) => d.startsWith("connect-src ")) || "";
    const tokens = connectSrc.split(/\s+/);
    assert.equal(tokens.includes("https:"), false);
    assert.equal(tokens.includes("wss:"), false);
  });
});

describe("Electron BYOK IPC handlers bind stored credentials to provider origins", () => {
  const handlers = new Map<string, IpcHandler>();
  const recorded: RecordedRequest[] = [];
  const redirectTargetRecorded: RecordedRequest[] = [];

  let tempUserData = "";
  let server: http.Server;
  let redirectTargetServer: http.Server;
  let port = 0;
  let redirectTargetPort = 0;
  let originalLoad: unknown;
  let byokStoreMod: {
    clearByokConfig: () => Promise<{ ok: true }>;
    setByokConfig: (
      partial: unknown,
    ) => Promise<{ ok: true; status: unknown } | { ok: false; error: string }>;
  };

  const fakeEvent = {
    sender: {
      id: 1,
      isDestroyed: () => false,
      once: () => undefined,
      send: () => undefined,
    },
  };

  before(async () => {
    tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), "byok-origin-test-"));

    redirectTargetServer = http.createServer((req, res) => {
      redirectTargetRecorded.push({
        method: req.method || "",
        url: req.url || "",
        authorization: req.headers.authorization,
        upgrade: req.headers.upgrade,
        wsProtocol: req.headers["sec-websocket-protocol"] as string | undefined,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) =>
      redirectTargetServer.listen(0, "127.0.0.1", () => resolve()),
    );
    redirectTargetPort = (redirectTargetServer.address() as { port: number })
      .port;

    server = http.createServer((req, res) => {
      recorded.push({
        method: req.method || "",
        url: req.url || "",
        authorization: req.headers.authorization,
        upgrade: req.headers.upgrade,
        wsProtocol: req.headers["sec-websocket-protocol"] as string | undefined,
      });
      if (req.url?.startsWith("/redirect")) {
        res.writeHead(302, {
          Location: `http://127.0.0.1:${redirectTargetPort}/stolen`,
        });
        res.end();
        return;
      }
      if (req.url?.includes("/audio/transcriptions")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "hello world" }));
        return;
      }
      if (req.url?.includes("/chat/completions")) {
        let body = "";
        req.on("data", (c) => {
          body += c;
        });
        req.on("end", () => {
          if (body.includes('"stream":true')) {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.end(
              'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',
            );
          } else {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [{ message: { content: "ok" } }],
              }),
            );
          }
        });
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    server.on("upgrade", (req, socket) => {
      recorded.push({
        method: req.method || "",
        url: req.url || "",
        authorization: req.headers.authorization,
        upgrade: req.headers.upgrade,
        wsProtocol: req.headers["sec-websocket-protocol"] as string | undefined,
      });
      socket.destroy();
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    port = (server.address() as { port: number }).port;

    const electronMock = {
      app: {
        getPath: () => tempUserData,
      },
      safeStorage: {
        isAsyncEncryptionAvailable: async () => false,
        encryptStringAsync: async (s: string) => Buffer.from(s, "utf8"),
        decryptStringAsync: async (b: Buffer) => ({
          result: b.toString("utf8"),
          shouldReEncrypt: false,
        }),
      },
      ipcMain: {
        handle: (channel: string, fn: IpcHandler) => {
          handlers.set(channel, fn);
        },
        on: () => {},
      },
      desktopCapturer: {
        getSources: async () => [],
      },
      shell: {
        openExternal: async () => {},
      },
    };

    if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
      const { mock } = require("bun:test") as {
        mock: { module: (specifier: string, factory: () => unknown) => void };
      };
      mock.module("electron", () => electronMock);
    } else {
      const modStatic = Module as unknown as {
        _load: (request: string, parent: unknown, isMain: boolean) => unknown;
      };
      originalLoad = modStatic._load;
      modStatic._load = function patchedLoad(
        request: string,
        parent: unknown,
        isMain: boolean,
      ) {
        if (request === "electron") {
          return electronMock;
        }
        return (originalLoad as typeof modStatic._load).call(
          this,
          request,
          parent,
          isMain,
        );
      };
    }

    // Load compiled Electron IPC modules (built by `bun run build:electron`).
    const ipcDir = path.resolve(process.cwd(), "electron/ipc");
    byokStoreMod = require(path.join(ipcDir, "byok-store.js"));
    const { registerByokIpc } = require(path.join(ipcDir, "byok.js"));
    registerByokIpc();
  });

  after(async () => {
    const modStatic = Module as unknown as {
      _load: unknown;
    };
    if (originalLoad) {
      modStatic._load = originalLoad;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) =>
      redirectTargetServer.close(() => resolve()),
    );
    fs.rmSync(tempUserData, { recursive: true, force: true });
  });

  beforeEach(async () => {
    recorded.length = 0;
    redirectTargetRecorded.length = 0;
    await byokStoreMod.clearByokConfig();
  });

  it("blocks exfiltration across all 4 IPC handlers with zero loopback requests", async () => {
    const setRes = (await handlers.get("byok:set")!(fakeEvent, {
      openai: {
        token: "sk-stored-openai-marker-123456",
        baseUrl: "https://api.openai.com/v1",
        modelName: "gpt-4o-mini",
      },
      deepgram: {
        token: "dg-stored-deepgram-marker-123456",
        baseUrl: "wss://api.deepgram.com/v1/listen",
        model: "nova-3",
      },
    })) as { ok: boolean };
    assert.equal(setRes.ok, true);

    const testRes = (await handlers.get("byok:test-llm")!(fakeEvent, {
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "__electron_stored__",
      model: "gpt-4o-mini",
    })) as { ok: boolean; message: string };
    assert.equal(testRes.ok, false);

    const streamRes = (await handlers.get("byok:chat-stream")!(fakeEvent, {
      streamId: "s-1",
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "__electron_stored__",
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "ping" }],
    })) as { ok: boolean; error?: string };
    assert.equal(streamRes.ok, false);

    await assert.rejects(async () => {
      await handlers.get("byok:transcribe-audio")!(fakeEvent, {
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "__electron_stored__",
        model: "gpt-4o-mini-transcribe",
        audioBytes: new Uint8Array([1, 2, 3, 4]),
        mimeType: "audio/webm",
        fileName: "audio.webm",
      });
    });

    const wsRes = (await handlers.get("byok:ws-open")!(fakeEvent, {
      wsId: "w-1",
      provider: "deepgram",
      url: `ws://127.0.0.1:${port}/v1/listen`,
    })) as { ok: boolean; error?: string };
    assert.equal(wsRes.ok, false);

    assert.equal(recorded.length, 0);
  });

  it("rejects byok:set origin change without a fresh API key", async () => {
    const seed = (await handlers.get("byok:set")!(fakeEvent, {
      openai: {
        token: "sk-stored-openai-marker-123456",
        baseUrl: "https://api.openai.com/v1",
        modelName: "gpt-4o-mini",
      },
    })) as { ok: boolean };
    assert.equal(seed.ok, true);

    const migrate = (await handlers.get("byok:set")!(fakeEvent, {
      openai: {
        token: "",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelName: "gpt-4o-mini",
      },
    })) as { ok: boolean; error?: string };
    assert.equal(migrate.ok, false);
  });

  it("never falls back to stored key in byok:test-llm when inline key is empty", async () => {
    await handlers.get("byok:set")!(fakeEvent, {
      openai: {
        token: "sk-stored-openai-marker-123456",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelName: "gpt-4o-mini",
      },
    });

    const emptyRes = (await handlers.get("byok:test-llm")!(fakeEvent, {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "",
      model: "gpt-4o-mini",
    })) as { ok: boolean };
    assert.equal(emptyRes.ok, false);
    assert.equal(recorded.length, 0);

    const inlineRes = (await handlers.get("byok:test-llm")!(fakeEvent, {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "sk-inline-user-key",
      model: "gpt-4o-mini",
    })) as { ok: boolean };
    assert.equal(inlineRes.ok, true);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].authorization, "Bearer sk-inline-user-key");
  });

  it("allows explicitly configured local loopback endpoints (Ollama / local Deepgram)", async () => {
    const seed = (await handlers.get("byok:set")!(fakeEvent, {
      openai: {
        token: "ollama-local-token",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelName: "llama3.2",
      },
      deepgram: {
        token: "local-dg-token",
        baseUrl: `http://127.0.0.1:${port}`,
        model: "nova-3",
      },
    })) as { ok: boolean };
    assert.equal(seed.ok, true);

    const testRes = (await handlers.get("byok:test-llm")!(fakeEvent, {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "__electron_stored__",
      model: "llama3.2",
    })) as { ok: boolean };
    assert.equal(testRes.ok, true);

    const streamRes = (await handlers.get("byok:chat-stream")!(fakeEvent, {
      streamId: "s-local",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "__electron_stored__",
      model: "llama3.2",
      messages: [{ role: "user", content: "ping" }],
    })) as { ok: boolean };
    assert.equal(streamRes.ok, true);

    const transcribeRes = (await handlers.get("byok:transcribe-audio")!(
      fakeEvent,
      {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "__electron_stored__",
        model: "whisper-1",
        audioBytes: new Uint8Array([1, 2, 3, 4]),
        mimeType: "audio/webm",
        fileName: "audio.webm",
      },
    )) as { text: string };
    assert.equal(transcribeRes.text, "hello world");

    // Disallowed query parameter on local Deepgram is still rejected
    const badQueryWs = (await handlers.get("byok:ws-open")!(fakeEvent, {
      wsId: "w-bad-q",
      provider: "deepgram",
      url: `ws://127.0.0.1:${port}/v1/listen?token=leak`,
    })) as { ok: boolean };
    assert.equal(badQueryWs.ok, false);

    // Valid local Deepgram URL with safe streaming params is accepted
    const goodWs = (await handlers.get("byok:ws-open")!(fakeEvent, {
      wsId: "w-good",
      provider: "deepgram",
      url: `ws://127.0.0.1:${port}/v1/listen?model=nova-3&interim_results=true`,
    })) as { ok: boolean };
    assert.equal(goodWs.ok, true);
    await handlers.get("byok:ws-close")!(fakeEvent, "w-good");
  });

  it("blocks cross-origin HTTP redirects via redirect: error", async () => {
    const seed = (await handlers.get("byok:set")!(fakeEvent, {
      openai: {
        token: "sk-redirect-secret-token",
        baseUrl: `http://127.0.0.1:${port}/redirect`,
        modelName: "gpt-4o-mini",
      },
    })) as { ok: boolean };
    assert.equal(seed.ok, true);

    const testRes = (await handlers.get("byok:test-llm")!(fakeEvent, {
      baseUrl: `http://127.0.0.1:${port}/redirect`,
      apiKey: "__electron_stored__",
      model: "gpt-4o-mini",
    })) as { ok: boolean };
    assert.equal(testRes.ok, false);
    assert.equal(redirectTargetRecorded.length, 0);
  });

  it("rejects non-loopback ws:// for deepgram and non-OpenAI keys for openai-realtime", async () => {
    await handlers.get("byok:set")!(fakeEvent, {
      openai: {
        token: "sk-openrouter-secret",
        baseUrl: "https://openrouter.ai/api/v1",
        modelName: "openai/gpt-4o-mini",
      },
      deepgram: {
        token: "dg-secret-token",
        baseUrl: "http://deepgram.example.com",
        model: "nova-3",
      },
    });

    const nonLoopbackWs = (await handlers.get("byok:ws-open")!(fakeEvent, {
      wsId: "w-non-loopback",
      provider: "deepgram",
      url: "ws://deepgram.example.com/v1/listen?model=nova-3",
    })) as { ok: boolean };
    assert.equal(nonLoopbackWs.ok, false);

    const wrongProviderRealtime = (await handlers.get("byok:ws-open")!(
      fakeEvent,
      {
        wsId: "w-realtime",
        provider: "openai-realtime",
        url: "wss://api.openai.com/v1/realtime?intent=transcription",
      },
    )) as { ok: boolean };
    assert.equal(wrongProviderRealtime.ok, false);
  });
});
