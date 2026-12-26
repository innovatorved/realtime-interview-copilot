import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { beforeEach, describe, it } from "node:test";
import {
  clearTokenParamCache,
  fetchWithTokenParamFallback,
  getCachedTokenParamMode,
  joinOpenAiUrl,
  setCachedTokenParamMode,
  TOKEN_PARAM_CACHE_MAX,
  type TokenParamField,
} from "./byok-shared";
import { streamChatCompletion } from "./openai-stream";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("BYOK token parameter support cache", () => {
  beforeEach(() => {
    clearTokenParamCache();
  });

  it("discovers max_completion_tokens on cold request and reuses on warm hit", async () => {
    const url = "https://api.openai.com/v1/chat/completions";
    const model = "gpt-5-mini";
    const sentFields: TokenParamField[] = [];

    const cold = await fetchWithTokenParamFallback({
      url,
      model,
      maxTokens: 512,
      send: async (field) => {
        sentFields.push(field);
        return jsonResponse(200, { ok: true });
      },
    });

    assert.equal(cold.response.status, 200);
    assert.equal(cold.tokenParamMode, "max_completion_tokens");
    assert.deepEqual(sentFields, ["max_completion_tokens"]);
    assert.equal(
      getCachedTokenParamMode(url, model),
      "max_completion_tokens",
    );

    const warmFields: TokenParamField[] = [];
    const warm = await fetchWithTokenParamFallback({
      url,
      model,
      maxTokens: 512,
      send: async (field) => {
        warmFields.push(field);
        return jsonResponse(200, { ok: true });
      },
    });

    assert.equal(warm.response.status, 200);
    assert.deepEqual(warmFields, ["max_completion_tokens"]);
  });

  it("discovers max_tokens on cold request (2 HTTP calls) and hits cache on warm turn (1 HTTP call)", async () => {
    const url = "https://compat.example.com/v1/chat/completions";
    const model = "llama-3.3-70b";
    const coldFields: TokenParamField[] = [];

    const cold = await fetchWithTokenParamFallback({
      url,
      model,
      maxTokens: 1024,
      send: async (field) => {
        coldFields.push(field);
        if (field === "max_completion_tokens") {
          return jsonResponse(400, {
            error: { message: "Unknown parameter: 'max_completion_tokens'." },
          });
        }
        return jsonResponse(200, { ok: true });
      },
    });

    assert.equal(cold.response.status, 200);
    assert.equal(cold.tokenParamMode, "max_tokens");
    assert.deepEqual(coldFields, ["max_completion_tokens", "max_tokens"]);
    assert.equal(getCachedTokenParamMode(url, model), "max_tokens");

    const warmFields: TokenParamField[] = [];
    const warm = await fetchWithTokenParamFallback({
      url,
      model,
      maxTokens: 1024,
      send: async (field) => {
        warmFields.push(field);
        return jsonResponse(200, { ok: true });
      },
    });

    assert.equal(warm.response.status, 200);
    assert.equal(warm.tokenParamMode, "max_tokens");
    assert.deepEqual(warmFields, ["max_tokens"]);
  });

  it("discovers none mode on cold request (3 HTTP calls) and hits cache on warm turn (1 HTTP call)", async () => {
    const url = "https://strict.example.com/v1/chat/completions";
    const model = "strict-model";
    const coldFields: TokenParamField[] = [];

    const cold = await fetchWithTokenParamFallback({
      url,
      model,
      maxTokens: 256,
      send: async (field) => {
        coldFields.push(field);
        if (field === "max_completion_tokens") {
          return jsonResponse(400, {
            error: { message: "Unsupported field: max_completion_tokens" },
          });
        }
        if (field === "max_tokens") {
          return jsonResponse(400, {
            error: { message: "Unsupported field: max_tokens" },
          });
        }
        return jsonResponse(200, { ok: true });
      },
    });

    assert.equal(cold.response.status, 200);
    assert.equal(cold.tokenParamMode, "none");
    assert.deepEqual(coldFields, ["max_completion_tokens", "max_tokens", null]);
    assert.equal(getCachedTokenParamMode(url, model), "none");

    const warmFields: TokenParamField[] = [];
    const warm = await fetchWithTokenParamFallback({
      url,
      model,
      maxTokens: 256,
      send: async (field) => {
        warmFields.push(field);
        return jsonResponse(200, { ok: true });
      },
    });

    assert.equal(warm.response.status, 200);
    assert.equal(warm.tokenParamMode, "none");
    assert.deepEqual(warmFields, [null]);
  });

  it("recovers from a stale cached mode when the provider changes token-param support", async () => {
    const url = "https://upgraded.example.com/v1/chat/completions";
    const model = "model-v2";
    setCachedTokenParamMode(url, model, "max_tokens");

    const attemptedFields: TokenParamField[] = [];
    const res = await fetchWithTokenParamFallback({
      url,
      model,
      maxTokens: 512,
      send: async (field) => {
        attemptedFields.push(field);
        if (field === "max_tokens") {
          return jsonResponse(400, {
            error: {
              message:
                "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens'.",
            },
          });
        }
        return jsonResponse(200, { ok: true });
      },
    });

    assert.equal(res.response.status, 200);
    assert.equal(res.tokenParamMode, "max_completion_tokens");
    assert.deepEqual(attemptedFields, ["max_tokens", "max_completion_tokens"]);
    assert.equal(
      getCachedTokenParamMode(url, model),
      "max_completion_tokens",
    );
  });

  it("does not retry or cache on non-token HTTP 400 errors", async () => {
    const url = "https://provider.example.com/v1/chat/completions";
    const model = "bad-context-model";
    const attemptedFields: TokenParamField[] = [];

    const res = await fetchWithTokenParamFallback({
      url,
      model,
      maxTokens: 512,
      send: async (field) => {
        attemptedFields.push(field);
        return jsonResponse(400, {
          error: { message: "This model's maximum context length is 8192." },
        });
      },
    });

    assert.equal(res.response.status, 400);
    assert.ok(res.errorText?.includes("maximum context length"));
    assert.deepEqual(attemptedFields, ["max_completion_tokens"]);
    assert.equal(getCachedTokenParamMode(url, model), undefined);
  });

  it("does not retry or cache on 401, 403, 429, or 500 errors", async () => {
    for (const status of [401, 403, 429, 500]) {
      clearTokenParamCache();
      const url = `https://err-${status}.example.com/v1/chat/completions`;
      const model = "gpt-4o";
      const attemptedFields: TokenParamField[] = [];

      const res = await fetchWithTokenParamFallback({
        url,
        model,
        maxTokens: 512,
        send: async (field) => {
          attemptedFields.push(field);
          return jsonResponse(status, {
            error: { message: `max_completion_tokens error ${status}` },
          });
        },
      });

      assert.equal(res.response.status, status);
      assert.equal(res.errorText, undefined);
      assert.deepEqual(attemptedFields, ["max_completion_tokens"]);
      assert.equal(getCachedTokenParamMode(url, model), undefined);
    }
  });

  it("skips cache reads and writes when maxTokens is missing or not positive", async () => {
    const url = "https://nocap.example.com/v1/chat/completions";
    const model = "gpt-4o";
    setCachedTokenParamMode(url, model, "max_tokens");

    for (const maxTokens of [undefined, 0, -10, Number.NaN]) {
      const attemptedFields: TokenParamField[] = [];
      const res = await fetchWithTokenParamFallback({
        url,
        model,
        maxTokens,
        send: async (field) => {
          attemptedFields.push(field);
          return jsonResponse(200, { ok: true });
        },
      });
      assert.equal(res.response.status, 200);
      assert.deepEqual(attemptedFields, [null]);
      // Existing cache entry must remain untouched
      assert.equal(getCachedTokenParamMode(url, model), "max_tokens");
    }

    clearTokenParamCache();
    await fetchWithTokenParamFallback({
      url,
      model,
      maxTokens: undefined,
      send: async () => jsonResponse(200, { ok: true }),
    });
    assert.equal(getCachedTokenParamMode(url, model), undefined);
  });

  it("normalizes completions URLs and evicts the oldest entry above 128 keys", () => {
    setCachedTokenParamMode(
      "HTTPS://API.Example.COM/v1/chat/completions/",
      "  my-model  ",
      "max_tokens",
    );
    assert.equal(
      getCachedTokenParamMode(
        "https://api.example.com/v1/chat/completions",
        "my-model",
      ),
      "max_tokens",
    );

    clearTokenParamCache();
    for (let i = 0; i < TOKEN_PARAM_CACHE_MAX + 5; i += 1) {
      setCachedTokenParamMode(
        "https://evict.example.com/v1/chat/completions",
        `model-${i}`,
        "max_tokens",
      );
    }

    // First 5 entries should have been evicted
    for (let i = 0; i < 5; i += 1) {
      assert.equal(
        getCachedTokenParamMode(
          "https://evict.example.com/v1/chat/completions",
          `model-${i}`,
        ),
        undefined,
      );
    }
    // Latest 128 entries should remain cached
    for (let i = 5; i < TOKEN_PARAM_CACHE_MAX + 5; i += 1) {
      assert.equal(
        getCachedTokenParamMode(
          "https://evict.example.com/v1/chat/completions",
          `model-${i}`,
        ),
        "max_tokens",
      );
    }
  });
});

interface MockServerState {
  requests: Array<Record<string, unknown>>;
  mode: "max_tokens" | "none";
  delayMs: number;
}

async function startMockOpenAiServer(
  initial: Pick<MockServerState, "mode" | "delayMs">,
): Promise<{
  baseUrl: string;
  state: MockServerState;
  close: () => Promise<void>;
}> {
  const state: MockServerState = {
    requests: [],
    mode: initial.mode,
    delayMs: initial.delayMs,
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const parsed = JSON.parse(
        Buffer.concat(chunks).toString("utf8") || "{}",
      ) as Record<string, unknown>;
      state.requests.push(parsed);

      setTimeout(() => {
        if ("max_completion_tokens" in parsed) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                message: "Unknown parameter: 'max_completion_tokens'.",
              },
            }),
          );
          return;
        }
        if (state.mode === "none" && "max_tokens" in parsed) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: {
                message: "Unknown parameter: 'max_tokens'.",
              },
            }),
          );
          return;
        }

        if (parsed.stream === false) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: "OK" } }],
            }),
          );
          return;
        }

        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello" } }] })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
      }, state.delayMs);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    state,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("streamChatCompletion HTTP request count and TTFT with mock server", () => {
  beforeEach(() => {
    clearTokenParamCache();
  });

  it("drops HTTP requests from 2 to 1 and cuts TTFT by ~1 round-trip for max_tokens providers", async () => {
    const delayMs = 45;
    const mock = await startMockOpenAiServer({ mode: "max_tokens", delayMs });
    try {
      const measureTurn = async () => {
        const beforeCount = mock.state.requests.length;
        const startedAt = performance.now();
        let ttftMs: number | undefined;
        let output = "";
        await streamChatCompletion({
          baseUrl: mock.baseUrl,
          apiKey: "sk-test-12345678",
          model: "legacy-max-tokens-model",
          messages: [{ role: "user", content: "Hi" }],
          aiSessionId: "sess-1",
          aiTraceId: "trace-1",
          aiSpanName: "copilot",
          maxTokens: 256,
          onDelta: (delta) => {
            if (ttftMs === undefined) {
              ttftMs = performance.now() - startedAt;
            }
            output += delta;
          },
        });
        return {
          output,
          httpCount: mock.state.requests.length - beforeCount,
          ttftMs: ttftMs ?? 0,
        };
      };

      const cold = await measureTurn();
      const warm = await measureTurn();

      assert.equal(cold.output, "Hello");
      assert.equal(warm.output, "Hello");
      assert.equal(cold.httpCount, 2);
      assert.equal(warm.httpCount, 1);
      assert.ok(
        cold.ttftMs - warm.ttftMs >= delayMs * 0.6,
        `Expected warm TTFT (${warm.ttftMs.toFixed(1)}ms) to be at least ~1 round-trip faster than cold TTFT (${cold.ttftMs.toFixed(1)}ms)`,
      );
    } finally {
      await mock.close();
    }
  });

  it("drops HTTP requests from 3 to 1 and cuts TTFT by ~2 round-trips for providers rejecting both token fields", async () => {
    const delayMs = 35;
    const mock = await startMockOpenAiServer({ mode: "none", delayMs });
    try {
      const measureTurn = async () => {
        const beforeCount = mock.state.requests.length;
        const startedAt = performance.now();
        let ttftMs: number | undefined;
        let output = "";
        await streamChatCompletion({
          baseUrl: mock.baseUrl,
          apiKey: "sk-test-12345678",
          model: "no-token-param-model",
          messages: [{ role: "user", content: "Hi" }],
          aiSessionId: "sess-2",
          aiTraceId: "trace-2",
          aiSpanName: "ask",
          maxTokens: 256,
          onDelta: (delta) => {
            if (ttftMs === undefined) {
              ttftMs = performance.now() - startedAt;
            }
            output += delta;
          },
        });
        return {
          output,
          httpCount: mock.state.requests.length - beforeCount,
          ttftMs: ttftMs ?? 0,
        };
      };

      const cold = await measureTurn();
      const warm = await measureTurn();

      assert.equal(cold.output, "Hello");
      assert.equal(warm.output, "Hello");
      assert.equal(cold.httpCount, 3);
      assert.equal(warm.httpCount, 1);
      assert.ok(
        cold.ttftMs - warm.ttftMs >= delayMs * 1.4,
        `Expected warm TTFT (${warm.ttftMs.toFixed(1)}ms) to be at least ~2 round-trips faster than cold TTFT (${cold.ttftMs.toFixed(1)}ms)`,
      );
    } finally {
      await mock.close();
    }
  });

  it("warms the cache during connection test so the first chat turn sends only 1 HTTP request", async () => {
    const mock = await startMockOpenAiServer({ mode: "max_tokens", delayMs: 5 });
    try {
      const url = joinOpenAiUrl(mock.baseUrl, "/chat/completions");
      const model = "warmup-model";

      // Simulate connection test warmup (mirrors byok:test-llm & LlmSettingsSection)
      const testRes = await fetchWithTokenParamFallback({
        url,
        model,
        maxTokens: 16,
        send: (tokenField) =>
          fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer sk-test-12345678",
            },
            body: JSON.stringify({
              model,
              messages: [{ role: "user", content: "Reply with OK." }],
              ...(tokenField ? { [tokenField]: 16 } : {}),
              stream: false,
            }),
          }),
      });
      assert.equal(testRes.response.status, 200);
      assert.equal(mock.state.requests.length, 2);
      assert.equal(getCachedTokenParamMode(url, model), "max_tokens");

      // First chat turn should now succeed in 1 HTTP request
      const beforeChat = mock.state.requests.length;
      let output = "";
      await streamChatCompletion({
        baseUrl: mock.baseUrl,
        apiKey: "sk-test-12345678",
        model,
        messages: [{ role: "user", content: "First question" }],
        aiSessionId: "sess-3",
        aiTraceId: "trace-3",
        aiSpanName: "copilot",
        maxTokens: 512,
        onDelta: (d) => {
          output += d;
        },
      });

      assert.equal(output, "Hello");
      assert.equal(mock.state.requests.length - beforeChat, 1);
      assert.equal(
        mock.state.requests[beforeChat]?.max_tokens,
        512,
      );
      assert.equal(
        "max_completion_tokens" in (mock.state.requests[beforeChat] ?? {}),
        false,
      );
    } finally {
      await mock.close();
    }
  });
});
