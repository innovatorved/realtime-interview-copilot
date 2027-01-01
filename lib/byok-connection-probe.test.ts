import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  clearTokenParamCache,
  probeOpenAiChatConnection,
  probeSttConnection,
} from "./byok-shared";
import { testLlmConnection, testSttConnection } from "./byok-stt-test";

function responseWithCancelableBody(
  bodyText: string,
  status: number,
  onCancel: () => void,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(bodyText));
    },
    cancel() {
      onCancel();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function hangingAbortFetch(): typeof fetch {
  return ((_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        const err = new Error("The operation was aborted.");
        err.name = "AbortError";
        reject(err);
        return;
      }
      signal?.addEventListener(
        "abort",
        () => {
          const err = new Error("The operation was aborted.");
          err.name = "AbortError";
          reject(err);
        },
        { once: true },
      );
    })) as unknown as typeof fetch;
}

describe("probeOpenAiChatConnection", () => {
  beforeEach(() => {
    clearTokenParamCache();
  });

  it("validates baseUrl, apiKey, and model before issuing a fetch", async () => {
    let called = false;
    const fetchImpl: typeof fetch = (async () => {
      called = true;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const missingKey = await probeOpenAiChatConnection({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "   ",
      model: "gpt-4o-mini",
      fetchImpl,
    });
    assert.equal(missingKey.ok, false);
    assert.match(missingKey.message, /Base URL, API key, and model name/);

    const missingModel = await probeOpenAiChatConnection({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      model: "",
      fetchImpl,
    });
    assert.equal(missingModel.ok, false);

    const invalidUrl = await probeOpenAiChatConnection({
      baseUrl: "ws://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      model: "gpt-4o-mini",
      fetchImpl,
    });
    assert.equal(invalidUrl.ok, false);
    assert.equal(called, false);
  });

  it("retries token param fallback, forwards reasoning_effort and redirect: 'error', and cancels res.body on 2xx", async () => {
    const capturedCalls: Array<{
      url: string;
      init?: RequestInit;
      body: Record<string, unknown>;
    }> = [];
    let bodyCancelled = false;

    const fetchImpl: typeof fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      capturedCalls.push({ url: String(input), init, body });

      if ("max_completion_tokens" in body) {
        return new Response(
          JSON.stringify({
            error: { message: "Unknown parameter: 'max_completion_tokens'" },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      if ("max_tokens" in body) {
        return new Response(
          JSON.stringify({
            error: { message: "Unsupported parameter: 'max_tokens'" },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      return responseWithCancelableBody('{"choices":[]}', 200, () => {
        bodyCancelled = true;
      });
    }) as unknown as typeof fetch;

    const res = await probeOpenAiChatConnection({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "Bearer sk-test-12345678",
      model: "o3-mini",
      reasoningEffort: "high",
      redirect: "error",
      fetchImpl,
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(typeof res.latencyMs, "number");
    assert.match(res.message, /^Connected \(\d+ms\)$/);
    assert.equal(bodyCancelled, true);

    assert.equal(capturedCalls.length, 3);
    assert.equal(
      capturedCalls[0].url,
      "https://api.openai.com/v1/chat/completions",
    );
    assert.equal(capturedCalls[0].init?.redirect, "error");
    assert.deepEqual(capturedCalls[0].init?.headers, {
      "Content-Type": "application/json",
      Authorization: "Bearer sk-test-12345678",
    });
    assert.equal(capturedCalls[0].body.max_completion_tokens, 16);
    assert.equal(capturedCalls[0].body.reasoning_effort, "high");
    assert.equal(capturedCalls[0].body.stream, false);

    assert.equal(capturedCalls[1].body.max_tokens, 16);
    assert.equal("max_completion_tokens" in capturedCalls[1].body, false);
    assert.equal(capturedCalls[1].body.reasoning_effort, "high");

    assert.equal("max_completion_tokens" in capturedCalls[2].body, false);
    assert.equal("max_tokens" in capturedCalls[2].body, false);
    assert.equal(capturedCalls[2].body.reasoning_effort, "high");
  });

  it("omits reasoning_effort when set to 'off' or undefined", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      sentBodies.push(
        JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      );
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    await probeOpenAiChatConnection({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      model: "gpt-4o-mini",
      reasoningEffort: "off",
      fetchImpl,
    });
    await probeOpenAiChatConnection({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      model: "gpt-4o-mini",
      fetchImpl,
    });

    assert.equal(sentBodies.length, 2);
    assert.equal("reasoning_effort" in sentBodies[0], false);
    assert.equal("reasoning_effort" in sentBodies[1], false);
  });

  it("aborts and returns a timeout message when timeoutMs elapses", async () => {
    const res = await probeOpenAiChatConnection({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      model: "gpt-4o-mini",
      timeoutMs: 25,
      fetchImpl: hangingAbortFetch(),
    });

    assert.equal(res.ok, false);
    assert.equal(typeof res.latencyMs, "number");
    assert.match(res.message, /timed out/i);
  });

  it("formats HTTP errors and scrubs secrets from both HTTP and network failures", async () => {
    const httpFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          error: {
            message:
              "Invalid key sk-secret12345678 with Bearer tok-abc123456789",
          },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    const httpRes = await probeOpenAiChatConnection({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-secret12345678",
      model: "gpt-4o-mini",
      fetchImpl: httpFetch,
    });

    assert.equal(httpRes.ok, false);
    assert.equal(httpRes.status, 401);
    assert.match(httpRes.message, /HTTP 401/);
    assert.match(httpRes.message, /\[redacted-key\]/);
    assert.match(httpRes.message, /\[redacted-bearer\]/);
    assert.ok(!httpRes.message.includes("sk-secret12345678"));

    const netFetch: typeof fetch = (async () => {
      throw new Error("Connection refused for sk-netsecret987654");
    }) as unknown as typeof fetch;

    const netRes = await probeOpenAiChatConnection({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-netsecret987654",
      model: "gpt-4o-mini",
      fetchImpl: netFetch,
    });

    assert.equal(netRes.ok, false);
    assert.match(netRes.message, /\[redacted-key\]/);
    assert.ok(!netRes.message.includes("sk-netsecret987654"));
  });
});

describe("probeSttConnection", () => {
  it("validates Deepgram (http/ws) and OpenAI (http-only) URLs and API keys", async () => {
    let called = false;
    const fetchImpl: typeof fetch = (async () => {
      called = true;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const badOpenAiWs = await probeSttConnection({
      provider: "openai",
      baseUrl: "wss://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      fetchImpl,
    });
    assert.equal(badOpenAiWs.ok, false);
    assert.match(badOpenAiWs.message, /OpenAI STT Base URL and API key/);

    const badDeepgram = await probeSttConnection({
      provider: "deepgram",
      baseUrl: "ftp://api.deepgram.com",
      apiKey: "dg-secret-12345678",
      fetchImpl,
    });
    assert.equal(badDeepgram.ok, false);
    assert.match(badDeepgram.message, /Deepgram Base URL and API key/);
    assert.equal(called, false);
  });

  it("probes Deepgram /v1/projects with Token auth, redirect: 'error', and cancels res.body on 2xx", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    let bodyCancelled = false;

    const fetchImpl: typeof fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      capturedUrl = String(input);
      capturedInit = init;
      return responseWithCancelableBody('{"projects":[]}', 200, () => {
        bodyCancelled = true;
      });
    }) as unknown as typeof fetch;

    const res = await probeSttConnection({
      provider: "deepgram",
      baseUrl: "wss://api.deepgram.com/v1/listen",
      apiKey: "dg-key-1234567890abcdef",
      redirect: "error",
      fetchImpl,
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(bodyCancelled, true);
    assert.equal(capturedUrl, "https://api.deepgram.com/v1/projects");
    assert.equal(capturedInit?.method, "GET");
    assert.equal(capturedInit?.redirect, "error");
    assert.deepEqual(capturedInit?.headers, {
      Authorization: "Token dg-key-1234567890abcdef",
    });
  });

  it("probes OpenAI STT /v1/models with Bearer auth, redirect: 'error', and cancels res.body on 2xx", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    let bodyCancelled = false;

    const fetchImpl: typeof fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      capturedUrl = String(input);
      capturedInit = init;
      return responseWithCancelableBody('{"data":[]}', 200, () => {
        bodyCancelled = true;
      });
    }) as unknown as typeof fetch;

    const res = await probeSttConnection({
      provider: "openai",
      baseUrl: "https://stt.example.com",
      apiKey: "sk-stt-12345678",
      redirect: "error",
      fetchImpl,
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(bodyCancelled, true);
    assert.equal(capturedUrl, "https://stt.example.com/v1/models");
    assert.equal(capturedInit?.method, "GET");
    assert.equal(capturedInit?.redirect, "error");
    assert.deepEqual(capturedInit?.headers, {
      Authorization: "Bearer sk-stt-12345678",
    });
  });

  it("aborts STT probe on timeout and scrubs secrets from HTTP/network errors", async () => {
    const timedOut = await probeSttConnection({
      provider: "deepgram",
      baseUrl: "https://api.deepgram.com",
      apiKey: "dg-key-1234567890abcdef",
      timeoutMs: 25,
      fetchImpl: hangingAbortFetch(),
    });
    assert.equal(timedOut.ok, false);
    assert.match(timedOut.message, /Speech-to-text connection test timed out/i);

    const errFetch: typeof fetch = (async () =>
      new Response("Authorization: Token dgsecret1234567890abcdef rejected", {
        status: 403,
      })) as unknown as typeof fetch;
    const httpErr = await probeSttConnection({
      provider: "deepgram",
      baseUrl: "https://api.deepgram.com",
      apiKey: "dgsecret1234567890abcdef",
      fetchImpl: errFetch,
    });
    assert.equal(httpErr.ok, false);
    assert.equal(httpErr.status, 403);
    assert.match(httpErr.message, /HTTP 403/);
    assert.ok(!httpErr.message.includes("dgsecret1234567890abcdef"));
  });
});

describe("testLlmConnection & testSttConnection wrappers", () => {
  it("forwards reasoningEffort through Electron IPC bridge and falls back to shared probes in browser", async () => {
    const originalWindow = (globalThis as { window?: unknown }).window;
    const originalFetch = globalThis.fetch;
    try {
      let capturedIpcArgs: Record<string, unknown> | undefined;
      (globalThis as { window?: unknown }).window = {
        electronAPI: {
          byok: {
            testLlm: async (args: Record<string, unknown>) => {
              capturedIpcArgs = args;
              return { ok: true, status: 200, latencyMs: 12, message: "OK" };
            },
            testStt: async () => ({
              ok: false,
              message: "Bad key sk-ipcsecret123456",
            }),
          },
        },
      };

      const ipcLlm = await testLlmConnection({
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test-12345678",
        model: "o3-mini",
        providerId: "prov-1",
        reasoningEffort: "medium",
      });
      assert.equal(ipcLlm.ok, true);
      assert.equal(capturedIpcArgs?.reasoningEffort, "medium");
      assert.equal(capturedIpcArgs?.providerId, "prov-1");

      const ipcStt = await testSttConnection({
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-ipcsecret123456",
      });
      assert.equal(ipcStt.ok, false);
      assert.ok(!ipcStt.message.includes("sk-ipcsecret123456"));

      // Browser fallback (no electronAPI)
      (globalThis as { window?: unknown }).window = {};
      let browserBody: Record<string, unknown> = {};
      globalThis.fetch = (async (
        _input: string | URL | Request,
        init?: RequestInit,
      ) => {
        browserBody = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch;

      const webLlm = await testLlmConnection({
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test-12345678",
        model: "o3-mini",
        reasoningEffort: "low",
      });
      assert.equal(webLlm.ok, true);
      assert.equal(browserBody.reasoning_effort, "low");
    } finally {
      (globalThis as { window?: unknown }).window = originalWindow;
      globalThis.fetch = originalFetch;
    }
  });
});
