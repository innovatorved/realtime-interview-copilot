import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "bun:test";
import type {
  ByokChatChunk,
  ByokChatStreamArgs,
  ByokTestSttArgs,
  ByokTestSttResult,
} from "../types";

type IpcHandler = (
  event: unknown,
  ...args: unknown[]
) => Promise<unknown> | unknown;

interface MockSender extends EventEmitter {
  id: number;
  isDestroyed: () => boolean;
  send: (channel: string, payload: unknown) => void;
}

let currentUserDataDir = "";
const ipcHandlers = new Map<string, IpcHandler>();

mock.module("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name === "userData" && currentUserDataDir) return currentUserDataDir;
      return currentUserDataDir || os.tmpdir();
    },
  },
  desktopCapturer: {
    getSources: async () => [],
  },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      ipcHandlers.set(channel, handler);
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
  shell: {
    openExternal: async () => {},
  },
}));

const store = await import("./byok-store");
const {
  CHAT_DELTA_COALESCE_INTERVAL_MS,
  CHAT_DELTA_COALESCE_MAX_CHARS,
  createChatDeltaCoalescer,
  registerByokNetworkIpc,
} = await import("./byok-network");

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
    ipcHandlers.clear();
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
      currentUserDataDir = "";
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

      const testStt = ipcHandlers.get("byok:test-stt") as
        | ((
            event: unknown,
            args: ByokTestSttArgs,
          ) => Promise<ByokTestSttResult>)
        | undefined;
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
      const testStt = ipcHandlers.get("byok:test-stt") as
        | ((
            event: unknown,
            args: ByokTestSttArgs,
          ) => Promise<ByokTestSttResult>)
        | undefined;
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

function createMockSender(id = 1): {
  sender: MockSender;
  chunks: ByokChatChunk[];
  destroy: (emitEvent?: boolean) => void;
} {
  let destroyed = false;
  const chunks: ByokChatChunk[] = [];
  const emitter = new EventEmitter() as MockSender;
  emitter.id = id;
  emitter.isDestroyed = () => destroyed;
  emitter.send = (channel: string, payload: unknown) => {
    if (channel === "byok:chat-chunk") {
      chunks.push(payload as ByokChatChunk);
    }
  };
  return {
    sender: emitter,
    chunks,
    destroy: (emitEvent = true) => {
      destroyed = true;
      if (emitEvent) {
        emitter.emit("destroyed");
      }
    },
  };
}

function encodeSseDelta(content: string): Uint8Array {
  const payload = JSON.stringify({
    choices: [{ delta: { content } }],
  });
  return new TextEncoder().encode(`data: ${payload}\n\n`);
}

function encodeSseDone(): Uint8Array {
  return new TextEncoder().encode("data: [DONE]\n\n");
}

function makeStreamArgs(
  streamId: string,
  overrides: Partial<ByokChatStreamArgs> = {},
): ByokChatStreamArgs {
  return {
    streamId,
    baseUrl: "https://api.openai.com/v1",
    apiKey: "sk-test-key-1234567890",
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "Hello" }],
    ...overrides,
  };
}

describe("createChatDeltaCoalescer", () => {
  it("flushes the first non-empty delta synchronously even at t=0 and ignores empty deltas", () => {
    const flushed: string[] = [];
    let currentTime = 0;
    let scheduledCount = 0;

    const coalescer = createChatDeltaCoalescer({
      onFlush: (delta) => flushed.push(delta),
      intervalMs: 30,
      now: () => currentTime,
      setTimeoutFn: ((fn: () => void, ms?: number) => {
        scheduledCount += 1;
        return setTimeout(fn, ms);
      }) as typeof setTimeout,
    });

    coalescer.push("");
    assert.deepEqual(flushed, []);
    assert.equal(scheduledCount, 0);

    coalescer.push("Hello");
    assert.deepEqual(flushed, ["Hello"]);
    assert.equal(scheduledCount, 0);

    currentTime = 5;
    coalescer.push(" world");
    assert.deepEqual(flushed, ["Hello"]);
    assert.equal(scheduledCount, 1);

    coalescer.cancel();
  });

  it("coalesces 600 tokens paced at 150 tokens/sec into bounded 30ms frames without losing text", () => {
    const flushed: string[] = [];
    let currentTime = 0;
    let nextTimerId = 1;
    const timers = new Map<number, { fireAt: number; fn: () => void }>();

    const setTimeoutFake = ((fn: () => void, ms = 0) => {
      const id = nextTimerId++;
      timers.set(id, { fireAt: currentTime + ms, fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;

    const clearTimeoutFake = ((id: ReturnType<typeof setTimeout>) => {
      timers.delete(id as unknown as number);
    }) as typeof clearTimeout;

    const advanceTo = (targetMs: number) => {
      while (true) {
        let earliestId: number | null = null;
        let earliestTime = Number.POSITIVE_INFINITY;
        for (const [id, entry] of timers.entries()) {
          if (entry.fireAt <= targetMs && entry.fireAt < earliestTime) {
            earliestTime = entry.fireAt;
            earliestId = id;
          }
        }
        if (earliestId === null) break;
        const entry = timers.get(earliestId);
        timers.delete(earliestId);
        currentTime = earliestTime;
        entry?.fn();
      }
      currentTime = targetMs;
    };

    const coalescer = createChatDeltaCoalescer({
      onFlush: (delta) => flushed.push(delta),
      intervalMs: CHAT_DELTA_COALESCE_INTERVAL_MS,
      now: () => currentTime,
      setTimeoutFn: setTimeoutFake,
      clearTimeoutFn: clearTimeoutFake,
    });

    const tokens = Array.from({ length: 600 }, (_, i) => `t${i} `);
    const tokenIntervalMs = 1000 / 150; // 150 tokens/sec

    for (let i = 0; i < tokens.length; i += 1) {
      advanceTo(i * tokenIntervalMs);
      coalescer.push(tokens[i]);
    }
    coalescer.flush();

    assert.equal(flushed.join(""), tokens.join(""));
    // 4000ms / 30ms ≈ 134 frames (4.5x reduction vs 600 unbatched deltas)
    assert.ok(
      flushed.length <= 140,
      `Expected <= 140 coalesced frames at 150 tok/s over 30ms window, got ${flushed.length}`,
    );
    assert.equal(timers.size, 0);
  });

  it("flushes immediately when buffered characters reach the safety cap", () => {
    const flushed: string[] = [];
    let currentTime = 1000;
    let clearedCount = 0;

    const coalescer = createChatDeltaCoalescer({
      onFlush: (delta) => flushed.push(delta),
      intervalMs: 30,
      maxBufferedChars: CHAT_DELTA_COALESCE_MAX_CHARS,
      now: () => currentTime,
      clearTimeoutFn: ((id: ReturnType<typeof setTimeout>) => {
        clearedCount += 1;
        clearTimeout(id);
      }) as typeof clearTimeout,
    });

    coalescer.push("first");
    assert.deepEqual(flushed, ["first"]);

    currentTime = 1005;
    coalescer.push("a".repeat(2000));
    assert.equal(flushed.length, 1);

    currentTime = 1010;
    coalescer.push("b".repeat(2100));
    assert.equal(flushed.length, 2);
    assert.equal(flushed[1], "a".repeat(2000) + "b".repeat(2100));
    assert.ok(clearedCount >= 1);

    coalescer.cancel();
  });
});

describe("byok:chat-stream IPC delta coalescing", () => {
  const originalFetch = globalThis.fetch;
  let chatStreamHandler: IpcHandler;
  let chatAbortHandler: IpcHandler;

  beforeEach(() => {
    ipcHandlers.clear();
    registerByokNetworkIpc();
    const streamHandler = ipcHandlers.get("byok:chat-stream");
    const abortHandler = ipcHandlers.get("byok:chat-abort");
    assert.ok(streamHandler, "byok:chat-stream handler should be registered");
    assert.ok(abortHandler, "byok:chat-abort handler should be registered");
    chatStreamHandler = streamHandler;
    chatAbortHandler = abortHandler;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("coalesces a 600-token synthetic SSE stream into <= 40 IPC delta frames while preserving exact text", async () => {
    const tokens = Array.from({ length: 600 }, (_, i) => `tok${i} `);
    const expectedText = tokens.join("");

    globalThis.fetch = mock(async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          // Emit 600 SSE token events across 20 rapid batches (30 tokens per batch, ~15ms apart)
          // to exercise both leading-edge flush and trailing-timer coalescing.
          const batchSize = 30;
          for (let i = 0; i < tokens.length; i += batchSize) {
            for (let j = i; j < i + batchSize && j < tokens.length; j += 1) {
              controller.enqueue(encodeSseDelta(tokens[j]));
            }
            if (i + batchSize < tokens.length) {
              await new Promise((r) => setTimeout(r, 15));
            }
          }
          controller.enqueue(encodeSseDone());
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const { sender, chunks } = createMockSender(101);
    const result = await chatStreamHandler(
      { sender },
      makeStreamArgs("stream-600"),
    );

    assert.deepEqual(result, { ok: true });

    const deltaChunks = chunks.filter((c) => typeof c.delta === "string");
    const doneChunk = chunks[chunks.length - 1];

    assert.deepEqual(doneChunk, { streamId: "stream-600", done: true });
    assert.equal(
      deltaChunks.map((c) => c.delta).join(""),
      expectedText,
      "Reconstructed text must match byte-for-byte",
    );
    assert.ok(
      deltaChunks.length <= 40,
      `Expected <= 40 IPC delta frames for 600 tokens, got ${deltaChunks.length}`,
    );
    assert.ok(
      deltaChunks.length >= 2,
      `Expected multiple coalesced frames, got ${deltaChunks.length}`,
    );
  });

  it("emits the first delta synchronously on arrival before any timer fires", async () => {
    let releaseRest!: () => void;
    const restGate = new Promise<void>((resolve) => {
      releaseRest = resolve;
    });
    let firstEnqueuedResolve!: () => void;
    const firstEnqueued = new Promise<void>((resolve) => {
      firstEnqueuedResolve = resolve;
    });

    globalThis.fetch = mock(async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encodeSseDelta("First"));
          firstEnqueuedResolve();
          await restGate;
          controller.enqueue(encodeSseDelta(" second"));
          controller.enqueue(encodeSseDelta(" third"));
          controller.enqueue(encodeSseDone());
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const { sender, chunks } = createMockSender(102);
    const pending = chatStreamHandler(
      { sender },
      makeStreamArgs("stream-ttft"),
    );

    await firstEnqueued;
    // Allow microtasks to drain the ReadableStream read, without waiting for the 30ms timer.
    for (let i = 0; i < 10 && chunks.length === 0; i += 1) {
      await Promise.resolve();
    }

    assert.equal(chunks.length, 1);
    assert.deepEqual(chunks[0], { streamId: "stream-ttft", delta: "First" });

    releaseRest();
    const res = await pending;
    assert.deepEqual(res, { ok: true });
    assert.equal(
      chunks
        .filter((c) => c.delta)
        .map((c) => c.delta)
        .join(""),
      "First second third",
    );
    assert.deepEqual(chunks[chunks.length - 1], {
      streamId: "stream-ttft",
      done: true,
    });
  });

  it("flushes trailing buffered deltas strictly before sending done: true", async () => {
    globalThis.fetch = mock(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encodeSseDelta("A"));
          controller.enqueue(encodeSseDelta("B"));
          controller.enqueue(encodeSseDelta("C"));
          controller.enqueue(encodeSseDone());
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const { sender, chunks } = createMockSender(103);
    const res = await chatStreamHandler(
      { sender },
      makeStreamArgs("stream-trailing"),
    );

    assert.deepEqual(res, { ok: true });
    // First token "A" flushes immediately, "B"+"C" coalesce and flush on completion before done: true.
    assert.deepEqual(chunks, [
      { streamId: "stream-trailing", delta: "A" },
      { streamId: "stream-trailing", delta: "BC" },
      { streamId: "stream-trailing", done: true },
    ]);
  });

  it("flushes buffered deltas before sending done: true with scrubbed error on mid-stream failure", async () => {
    globalThis.fetch = mock(async () => {
      let step = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (step === 0) {
            step += 1;
            controller.enqueue(encodeSseDelta("Partial "));
            return;
          }
          if (step === 1) {
            step += 1;
            controller.enqueue(encodeSseDelta("buffered"));
            return;
          }
          controller.error(
            new Error("Upstream failure with key sk-live-secret1234567890abcd"),
          );
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const { sender, chunks } = createMockSender(104);
    const res = (await chatStreamHandler(
      { sender },
      makeStreamArgs("stream-error"),
    )) as { ok: boolean; error?: string; aborted?: boolean };

    assert.equal(res.ok, false);
    assert.equal(res.aborted, false);
    assert.ok(res.error && !res.error.includes("sk-live-secret1234567890abcd"));

    // Leading delta + trailing buffered delta must precede the terminal error chunk.
    assert.equal(chunks.length, 3);
    assert.deepEqual(chunks[0], {
      streamId: "stream-error",
      delta: "Partial ",
    });
    assert.deepEqual(chunks[1], {
      streamId: "stream-error",
      delta: "buffered",
    });
    assert.equal(chunks[2].streamId, "stream-error");
    assert.equal(chunks[2].done, true);
    assert.equal(chunks[2].error, res.error);
  });

  it("cancels pending flush timers on abort and sends zero post-abort chunks", async () => {
    let bufferedReadyResolve!: () => void;
    const bufferedReady = new Promise<void>((resolve) => {
      bufferedReadyResolve = resolve;
    });

    globalThis.fetch = mock(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encodeSseDelta("Start "));
            controller.enqueue(encodeSseDelta("buffered-that-must-not-send"));
            bufferedReadyResolve();
            signal?.addEventListener(
              "abort",
              () => {
                controller.error(new DOMException("Aborted", "AbortError"));
              },
              { once: true },
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    ) as unknown as typeof fetch;

    const { sender, chunks } = createMockSender(105);
    const pending = chatStreamHandler(
      { sender },
      makeStreamArgs("stream-abort"),
    );

    await bufferedReady;
    // Let the first delta flush and the second delta buffer with a pending 30ms timer.
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(chunks, [{ streamId: "stream-abort", delta: "Start " }]);

    await chatAbortHandler({ sender }, "stream-abort");
    const res = await pending;
    assert.deepEqual(res, { ok: false, error: "Aborted", aborted: true });

    // Wait longer than the 30ms coalesce window to ensure no leaked timer fires.
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(chunks, [{ streamId: "stream-abort", delta: "Start " }]);
  });

  it("cancels pending timers and suppresses chunks when event.sender is destroyed mid-stream", async () => {
    let bufferedReadyResolve!: () => void;
    const bufferedReady = new Promise<void>((resolve) => {
      bufferedReadyResolve = resolve;
    });

    globalThis.fetch = mock(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encodeSseDelta("BeforeClose "));
            controller.enqueue(encodeSseDelta("buffered-after-close"));
            bufferedReadyResolve();
            signal?.addEventListener(
              "abort",
              () => {
                controller.error(new DOMException("Aborted", "AbortError"));
              },
              { once: true },
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    ) as unknown as typeof fetch;

    const { sender, chunks, destroy } = createMockSender(106);
    const pending = chatStreamHandler(
      { sender },
      makeStreamArgs("stream-destroyed"),
    );

    await bufferedReady;
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(chunks, [
      { streamId: "stream-destroyed", delta: "BeforeClose " },
    ]);

    destroy(true);
    const res = await pending;
    assert.deepEqual(res, { ok: false, error: "Aborted", aborted: true });

    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(chunks, [
      { streamId: "stream-destroyed", delta: "BeforeClose " },
    ]);
  });
});
