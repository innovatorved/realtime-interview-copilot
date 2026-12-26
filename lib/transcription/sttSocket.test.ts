import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type {
  ByokWsEvent,
  ByokWsOpenArgs,
  ByokWsSendArgs,
} from "../../electron/types";
import { openSttSocket } from "./sttSocket";

type IpcInvokeHandler = (event: MockIpcEvent, ...args: unknown[]) => unknown;
type IpcOnHandler = (event: MockIpcEvent, ...args: unknown[]) => void;

interface MockIpcEvent {
  sender: {
    id: number;
    isDestroyed: () => boolean;
    send: (channel: string, payload: ByokWsEvent) => void;
    once: (event: string, listener: () => void) => void;
  };
}

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readonly protocols: string | string[] | undefined;
  readyState: number = MockWebSocket.CONNECTING;
  sent: Array<string | Uint8Array> = [];
  throwOnSend = false;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    MockWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string | Uint8Array): void {
    if (this.throwOnSend) {
      throw new Error("Simulated socket send failure");
    }
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.emit("close", { code, reason });
  }

  triggerOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.emit("open", {});
  }

  triggerClose(code = 1000, reason = ""): void {
    this.readyState = MockWebSocket.CLOSED;
    this.emit("close", { code, reason });
  }

  private emit(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }
}

function createDeferredBlob(bytes: number[]): {
  blob: Blob;
  started: () => boolean;
  resolve: () => void;
  reject: (err: Error) => void;
} {
  let isStarted = false;
  let resolveFn: ((buf: ArrayBuffer) => void) | null = null;
  let rejectFn: ((err: Error) => void) | null = null;
  const promise = new Promise<ArrayBuffer>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });

  const blob = {
    arrayBuffer: () => {
      isStarted = true;
      return promise;
    },
  } as unknown as Blob;

  return {
    blob,
    started: () => isStarted,
    resolve: () => {
      const buf = new Uint8Array(bytes).buffer;
      resolveFn?.(buf);
    },
    reject: (err: Error) => {
      rejectFn?.(err);
    },
  };
}

async function flushQueue(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const handleRegistry = new Map<string, IpcInvokeHandler>();
const onRegistry = new Map<string, IpcOnHandler>();
let wsEventListeners: Array<(ev: ByokWsEvent) => void> = [];
let sendCount = 0;
let replyCount = 0;
let sendDelayMs = 0;
let pendingMainTimers: Array<ReturnType<typeof setTimeout>> = [];

const mockIpcMain = {
  handle(channel: string, listener: IpcInvokeHandler) {
    handleRegistry.set(channel, listener);
  },
  on(channel: string, listener: IpcOnHandler) {
    onRegistry.set(channel, listener);
  },
};

const mockSender: MockIpcEvent["sender"] = {
  id: 1,
  isDestroyed: () => false,
  send(channel: string, payload: ByokWsEvent) {
    if (channel !== "byok:ws-event") return;
    for (const listener of [...wsEventListeners]) {
      listener(payload);
    }
  },
  once() {
    /* noop for unit test */
  },
};

const mockIpcRenderer = {
  async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    const handler = handleRegistry.get(channel);
    if (!handler) {
      throw new Error(`No ipcMain.handle registered for ${channel}`);
    }
    const result = await handler({ sender: mockSender }, ...args);
    replyCount += 1;
    return result;
  },
  send(channel: string, ...args: unknown[]): void {
    sendCount += 1;
    const handler = onRegistry.get(channel);
    if (!handler) {
      throw new Error(`No ipcMain.on registered for ${channel}`);
    }
    if (sendDelayMs > 0) {
      const timer = setTimeout(() => {
        handler({ sender: mockSender }, ...args);
      }, sendDelayMs);
      pendingMainTimers.push(timer);
      return;
    }
    handler({ sender: mockSender }, ...args);
  },
};

let registerByokWsIpc: () => void;
let originalWebSocket = globalThis.WebSocket;
let originalWindowDescriptor: PropertyDescriptor | undefined;
let sttSocketMocksActive = false;

describe("one-way IPC for transcription WebSocket sends", () => {
  before(async () => {
    const bunTestModule = "bun:test";
    const bunTest = (await import(bunTestModule)) as {
      mock: {
        module: (id: string, factory: () => Record<string, unknown>) => void;
      };
    };

    bunTest.mock.module("electron", () => ({
      ipcMain: mockIpcMain,
      app: { getPath: () => "/tmp" },
      desktopCapturer: { getSources: async () => [] },
      safeStorage: {
        isEncryptionAvailable: () => false,
        isAsyncEncryptionAvailable: async () => false,
        encryptStringAsync: async (s: string) => Buffer.from(s, "utf8"),
        decryptStringAsync: async (b: Buffer) => ({
          result: b.toString("utf8"),
          shouldReEncrypt: false,
        }),
      },
    }));

    const byokStorePath = "../../electron/ipc/byok-store";
    const realByokStore = {
      ...(await import(byokStorePath)),
    } as Record<string, (...args: unknown[]) => unknown>;

    sttSocketMocksActive = true;
    bunTest.mock.module(byokStorePath, () => ({
      ...realByokStore,
      ensureByokConfigLoaded: (...args: unknown[]) =>
        sttSocketMocksActive
          ? Promise.resolve()
          : realByokStore.ensureByokConfigLoaded(...args),
      resolveStoredDeepgramToken: (...args: unknown[]) =>
        sttSocketMocksActive
          ? "dg-test-token"
          : realByokStore.resolveStoredDeepgramToken(...args),
      resolveStoredOpenAiSttToken: (...args: unknown[]) =>
        sttSocketMocksActive
          ? "sk-test-token"
          : realByokStore.resolveStoredOpenAiSttToken(...args),
      resolveStoredDeepgramConfig: (...args: unknown[]) =>
        sttSocketMocksActive
          ? {
              token: "dg-test-token",
              baseUrl: "wss://api.deepgram.com",
            }
          : realByokStore.resolveStoredDeepgramConfig(...args),
      resolveStoredOpenAiSttConfig: (...args: unknown[]) =>
        sttSocketMocksActive
          ? {
              token: "sk-test-token",
              baseUrl: "wss://api.openai.com",
            }
          : realByokStore.resolveStoredOpenAiSttConfig(...args),
    }));

    const byokWsPath = "../../electron/ipc/byok-ws";
    const byokWsModule = (await import(byokWsPath)) as {
      registerByokWsIpc: () => void;
    };
    registerByokWsIpc = byokWsModule.registerByokWsIpc;
  });

  after(() => {
    sttSocketMocksActive = false;
  });

  beforeEach(() => {
    originalWebSocket = globalThis.WebSocket;
    originalWindowDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "window",
    );
    handleRegistry.clear();
    onRegistry.clear();
    wsEventListeners = [];
    MockWebSocket.instances = [];
    sendCount = 0;
    replyCount = 0;
    sendDelayMs = 0;
    pendingMainTimers = [];

    (globalThis as { WebSocket: unknown }).WebSocket = MockWebSocket;
    registerByokWsIpc();

    (globalThis as { window?: unknown }).window = {
      electronAPI: {
        byok: {
          wsOpen: (args: ByokWsOpenArgs) =>
            mockIpcRenderer.invoke("byok:ws-open", args),
          wsSend: (args: ByokWsSendArgs): void => {
            mockIpcRenderer.send("byok:ws-send", args);
          },
          wsClose: (wsId: string, code?: number, reason?: string) =>
            mockIpcRenderer.invoke("byok:ws-close", wsId, code, reason),
          onWsEvent: (cb: (ev: ByokWsEvent) => void) => {
            wsEventListeners.push(cb);
            return () => {
              wsEventListeners = wsEventListeners.filter((fn) => fn !== cb);
            };
          },
        },
      },
    };
  });

  afterEach(() => {
    for (const timer of pendingMainTimers) {
      clearTimeout(timer);
    }
    pendingMainTimers = [];
    (globalThis as { WebSocket: unknown }).WebSocket = originalWebSocket;
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, "window", originalWindowDescriptor);
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  });
  it("registers byok:ws-send on ipcMain.on (not ipcMain.handle) and dispatches sendText synchronously without replies", async () => {
    assert.equal(onRegistry.has("byok:ws-send"), true);
    assert.equal(handleRegistry.has("byok:ws-send"), false);

    let opened = false;
    const handle = openSttSocket({
      provider: "openai-realtime",
      url: "wss://api.openai.com/v1/realtime?intent=transcription",
      browserProtocols: [],
      onOpen: () => {
        opened = true;
      },
    });

    await flushQueue();
    assert.equal(MockWebSocket.instances.length, 1);
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();
    assert.equal(opened, true);

    // Reset counts after wsOpen so we measure only send traffic.
    sendCount = 0;
    replyCount = 0;

    handle.sendText('{"type":"input_audio_buffer.append","audio":"AAAA"}');
    handle.sendText('{"type":"input_audio_buffer.commit"}');

    // Delivered synchronously without waiting on microtasks or IPC replies.
    assert.equal(sendCount, 2);
    assert.equal(replyCount, 0);
    assert.deepEqual(ws.sent, [
      '{"type":"input_audio_buffer.append","audio":"AAAA"}',
      '{"type":"input_audio_buffer.commit"}',
    ]);

    handle.close();
  });

  it("starts blob.arrayBuffer() eagerly, preserves FIFO order under out-of-order resolution, and orders queued sendText behind pending blobs", async () => {
    const handle = openSttSocket({
      provider: "deepgram",
      url: "wss://api.deepgram.com/v1/listen",
      browserProtocols: [],
    });

    await flushQueue();
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();

    const first = createDeferredBlob([1, 2]);
    const second = createDeferredBlob([3, 4]);

    handle.sendBlob(first.blob);
    handle.sendBlob(second.blob);
    handle.sendText('{"type":"CloseStream"}');

    // Both blob reads start immediately instead of blocking on prior IPC round-trips.
    assert.equal(first.started(), true);
    assert.equal(second.started(), true);

    // Resolve second blob before first blob.
    second.resolve();
    await flushQueue();
    assert.equal(ws.sent.length, 0);

    // Once first blob resolves, all frames flush in strict FIFO order.
    first.resolve();
    await flushQueue();

    assert.equal(ws.sent.length, 3);
    assert.deepEqual(Array.from(ws.sent[0] as Uint8Array), [1, 2]);
    assert.deepEqual(Array.from(ws.sent[1] as Uint8Array), [3, 4]);
    assert.equal(ws.sent[2], '{"type":"CloseStream"}');

    // After pending blobs drain, subsequent sendText dispatches synchronously again.
    handle.sendText('{"type":"KeepAlive"}');
    assert.equal(ws.sent.length, 4);
    assert.equal(ws.sent[3], '{"type":"KeepAlive"}');

    handle.close();
  });

  it("drops frames after local close() and main-process close events, and safely handles ArrayBuffer and send errors", async () => {
    const handle = openSttSocket({
      provider: "deepgram",
      url: "wss://api.deepgram.com/v1/listen",
      browserProtocols: [],
    });

    await flushQueue();
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();

    const byokSendHandler = onRegistry.get("byok:ws-send");
    assert.ok(byokSendHandler);
    handle.sendText("before-close");
    assert.equal(ws.sent.length, 1);

    // Suppresses ws.send errors without throwing.
    ws.throwOnSend = true;
    assert.doesNotThrow(() => handle.sendText("will-throw"));
    ws.throwOnSend = false;

    // Blob queued before close() resolves after close() and must be dropped.
    const lateBlob = createDeferredBlob([5, 6]);
    handle.sendBlob(lateBlob.blob);
    handle.close();

    lateBlob.resolve();
    handle.sendText("after-close");
    await flushQueue();

    assert.deepEqual(ws.sent, ["before-close"]);

    // Main-process close event also drops late-resolving blobs and subsequent frames.
    const handle2 = openSttSocket({
      provider: "deepgram",
      url: "wss://api.deepgram.com/v1/listen",
      browserProtocols: [],
    });
    await flushQueue();
    const ws2 = MockWebSocket.instances[1];
    ws2.triggerOpen();

    const lateBlob2 = createDeferredBlob([7, 8]);
    handle2.sendBlob(lateBlob2.blob);
    ws2.triggerClose(1001, "going away");
    lateBlob2.resolve();
    handle2.sendText("after-remote-close");
    await flushQueue();
    assert.equal(ws2.sent.length, 0);

    // Main-process handler forwards ArrayBuffer for open sockets and ignores unknown/invalid payloads.
    const openWsId = "direct-arraybuffer-socket";
    const wsOpenHandler = handleRegistry.get("byok:ws-open");
    assert.ok(wsOpenHandler);
    await wsOpenHandler(
      { sender: mockSender },
      {
        wsId: openWsId,
        provider: "deepgram",
        url: "wss://api.deepgram.com/v1/listen",
      },
    );
    const ws3 = MockWebSocket.instances[2];
    ws3.triggerOpen();
    const rawBuf = new Uint8Array([9, 8, 7]).buffer;
    byokSendHandler({ sender: mockSender }, { wsId: openWsId, data: rawBuf });
    assert.equal(ws3.sent.length, 1);
    assert.deepEqual(Array.from(ws3.sent[0] as Uint8Array), [9, 8, 7]);

    assert.doesNotThrow(() =>
      byokSendHandler(
        { sender: mockSender },
        { wsId: "unknown-id", data: rawBuf },
      ),
    );
    assert.doesNotThrow(() =>
      byokSendHandler(
        { sender: mockSender },
        { wsId: openWsId, data: null as unknown as string },
      ),
    );
    assert.equal(ws3.sent.length, 1);
    ws3.close();
  });

  it("sends 1,000 chunks with 1,000 one-way ipcRenderer.send calls and 0 IPC replies", async () => {
    const handle = openSttSocket({
      provider: "openai-realtime",
      url: "wss://api.openai.com/v1/realtime?intent=transcription",
      browserProtocols: [],
    });

    await flushQueue();
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();

    sendCount = 0;
    replyCount = 0;

    for (let i = 0; i < 1000; i += 1) {
      handle.sendText(`chunk-${i}`);
    }

    assert.equal(sendCount, 1000);
    assert.equal(replyCount, 0);
    assert.equal(ws.sent.length, 1000);
    assert.equal(ws.sent[0], "chunk-0");
    assert.equal(ws.sent[999], "chunk-999");

    handle.close();
  });

  it("does not stall renderer sendText or sendBlob dispatch when main-process handling is delayed by 50ms", async () => {
    const handle = openSttSocket({
      provider: "deepgram",
      url: "wss://api.deepgram.com/v1/listen",
      browserProtocols: [],
    });

    await flushQueue();
    const ws = MockWebSocket.instances[0];
    ws.triggerOpen();

    sendDelayMs = 50;
    sendCount = 0;
    replyCount = 0;

    const textStart = performance.now();
    for (let i = 0; i < 10; i += 1) {
      handle.sendText(`text-${i}`);
    }
    const textElapsedMs = performance.now() - textStart;

    assert.equal(sendCount, 10);
    assert.equal(replyCount, 0);
    assert.ok(
      textElapsedMs < 25,
      `Expected non-blocking sendText dispatch (<25ms), got ${textElapsedMs.toFixed(2)}ms`,
    );

    const blobs = Array.from(
      { length: 5 },
      (_, i) => new Blob([new Uint8Array([i])]),
    );
    const blobStart = performance.now();
    for (const blob of blobs) {
      handle.sendBlob(blob);
    }
    // Wait for renderer-side blob.arrayBuffer() + ipcRenderer.send queueing (not the 50ms main delay).
    await flushQueue();
    const blobElapsedMs = performance.now() - blobStart;

    assert.equal(sendCount, 15);
    assert.equal(replyCount, 0);
    assert.ok(
      blobElapsedMs < 25,
      `Expected non-blocking sendBlob dispatch (<25ms), got ${blobElapsedMs.toFixed(2)}ms`,
    );

    // Wait for delayed main-process handlers to deliver all 15 frames.
    await new Promise((resolve) => setTimeout(resolve, 75));
    assert.equal(ws.sent.length, 15);
    assert.equal(replyCount, 0);

    handle.close();
  });
});
