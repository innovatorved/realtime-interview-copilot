import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  buildMaskedByokStatus,
  clearTokenParamCache,
  mergeByokPartial,
  SSE_BUFFER_MAX,
  streamOpenAiChatCompletion,
  transcribeOpenAiAudio,
} from "./byok-shared";
import { streamChatCompletion } from "./openai-stream";

function sseResponseFromChunks(
  chunks: string[],
  onCancel?: () => void,
): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index++]));
      } else {
        controller.close();
      }
    },
    cancel() {
      onCancel?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("streamOpenAiChatCompletion", () => {
  beforeEach(() => {
    clearTokenParamCache();
  });

  it("handles split \\r and \\n SSE chunk boundaries without dropping tokens", async () => {
    const deltas: string[] = [];
    const fetchImpl: typeof fetch = (async () =>
      sseResponseFromChunks([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hel" } }] })}\r`,
        `\n\r\ndata: ${JSON.stringify({ choices: [{ delta: { content: "lo" } }] })}\r`,
        "\n",
        "\r",
        "\n",
        `data: ${JSON.stringify({ choices: [{ delta: { content: " world" } }] })}\r\n\r\n`,
        "data: [DONE]\r",
        "\n\r\n",
      ])) as unknown as typeof fetch;

    await streamOpenAiChatCompletion({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "Say hello" }],
      onDelta: (d) => deltas.push(d),
      fetchImpl,
    });

    assert.equal(deltas.join(""), "Hello world");
  });

  it("recognizes trimmed [DONE] frames, cancels the reader, and ignores trailing frames", async () => {
    let cancelled = false;
    const deltas: string[] = [];
    const fetchImpl: typeof fetch = (async () =>
      sseResponseFromChunks(
        [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "First" } }] })}\n\n`,
          "data:   [DONE]   \r\n\r\n",
          `data: ${JSON.stringify({ choices: [{ delta: { content: "ShouldNotEmit" } }] })}\n\n`,
        ],
        () => {
          cancelled = true;
        },
      )) as unknown as typeof fetch;

    await streamOpenAiChatCompletion({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "Hi" }],
      onDelta: (d) => deltas.push(d),
      fetchImpl,
    });

    assert.deepEqual(deltas, ["First"]);
    assert.equal(cancelled, true);
  });

  it("throws SSE buffer overflow when buffered bytes exceed SSE_BUFFER_MAX", async () => {
    const oversizedChunk = "x".repeat(SSE_BUFFER_MAX + 1);
    const fetchImpl: typeof fetch = (async () =>
      sseResponseFromChunks([oversizedChunk])) as unknown as typeof fetch;

    await assert.rejects(
      () =>
        streamOpenAiChatCompletion({
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-test-12345678",
          model: "gpt-4o-mini",
          messages: [{ role: "user", content: "Hi" }],
          onDelta: () => {},
          fetchImpl,
        }),
      /SSE buffer overflow/,
    );
  });

  it("forwards redirect: 'error', signal, OpenRouter reasoning payload, and reuses token param fallback", async () => {
    const capturedCalls: Array<{
      url: string;
      init?: RequestInit;
      body: Record<string, unknown>;
    }> = [];
    const controller = new AbortController();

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

      return sseResponseFromChunks([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "OK" } }] })}\n\n`,
        "data: [DONE]\n\n",
      ]);
    }) as unknown as typeof fetch;

    const deltas: string[] = [];
    await streamOpenAiChatCompletion({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-test-12345678",
      model: "openai/o3-mini",
      messages: [{ role: "user", content: "Reason" }],
      maxTokens: 512,
      reasoningEffort: "high",
      redirect: "error",
      signal: controller.signal,
      onDelta: (d) => deltas.push(d),
      fetchImpl,
    });

    assert.deepEqual(deltas, ["OK"]);
    assert.equal(capturedCalls.length, 2);
    assert.equal(
      capturedCalls[0].url,
      "https://openrouter.ai/api/v1/chat/completions",
    );
    assert.equal(capturedCalls[0].init?.redirect, "error");
    assert.equal(capturedCalls[0].init?.signal, controller.signal);
    assert.equal(capturedCalls[0].body.max_completion_tokens, 512);
    assert.equal(capturedCalls[0].body.reasoning_effort, "high");
    assert.deepEqual(capturedCalls[0].body.reasoning, { effort: "high" });

    assert.equal(capturedCalls[1].init?.redirect, "error");
    assert.equal(capturedCalls[1].body.max_tokens, 512);
    assert.equal("max_completion_tokens" in capturedCalls[1].body, false);
  });

  it("omits reasoning fields when reasoningEffort is 'off' and formats HTTP errors", async () => {
    let sentBody: Record<string, unknown> = {};
    const fetchImpl: typeof fetch = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      return new Response(
        JSON.stringify({
          error: { message: "Invalid key sk-secret12345678" },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await assert.rejects(
      () =>
        streamOpenAiChatCompletion({
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: "sk-secret12345678",
          model: "openai/gpt-4o",
          messages: [{ role: "user", content: "Hi" }],
          reasoningEffort: "off",
          onDelta: () => {},
          fetchImpl,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /HTTP 401/);
        assert.match(err.message, /\[redacted-key\]/);
        assert.ok(!err.message.includes("sk-secret12345678"));
        return true;
      },
    );

    assert.equal("reasoning_effort" in sentBody, false);
    assert.equal("reasoning" in sentBody, false);
  });

  it("browser streamChatCompletion uses the shared split CR/LF SSE parser", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        sseResponseFromChunks([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Web" } }] })}\r`,
          `\n\r\ndata: ${JSON.stringify({ choices: [{ delta: { content: "Sync" } }] })}\r\n\r\n`,
          "data:  [DONE] \r",
          "\n\r\n",
        ])) as unknown as typeof fetch;

      const deltas: string[] = [];
      await streamChatCompletion({
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test-12345678",
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "Sync" }],
        aiSessionId: "sess-sse",
        aiTraceId: "trace-sse",
        aiSpanName: "copilot",
        onDelta: (d) => deltas.push(d),
      });

      assert.equal(deltas.join(""), "WebSync");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("transcribeOpenAiAudio", () => {
  it("assembles FormData, forwards redirect: 'error' and signal, and parses JSON responses", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const controller = new AbortController();

    const fetchImpl: typeof fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ text: "  hello interview  " }), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }) as unknown as typeof fetch;

    const text = await transcribeOpenAiAudio({
      baseUrl: "https://stt.example.com",
      apiKey: "sk-stt-12345678",
      model: "whisper-1",
      language: "  en  ",
      blob: new Blob(["audio-bytes"], { type: "audio/webm" }),
      fileName: "clip.webm",
      redirect: "error",
      signal: controller.signal,
      fetchImpl,
    });

    assert.equal(text, "hello interview");
    assert.equal(
      capturedUrl,
      "https://stt.example.com/v1/audio/transcriptions",
    );
    assert.equal(capturedInit?.method, "POST");
    assert.equal(capturedInit?.redirect, "error");
    assert.equal(capturedInit?.signal, controller.signal);
    assert.deepEqual(capturedInit?.headers, {
      Authorization: "Bearer sk-stt-12345678",
    });

    assert.ok(capturedInit?.body instanceof FormData);
    assert.equal(capturedInit.body.get("model"), "whisper-1");
    assert.equal(capturedInit.body.get("language"), "en");
    const file = capturedInit.body.get("file");
    assert.ok(file instanceof File);
    assert.equal(file.name, "clip.webm");
  });

  it("parses plain-text responses and omits blank language field", async () => {
    const capturedForms: FormData[] = [];
    const fetchImpl: typeof fetch = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      if (init?.body instanceof FormData) {
        capturedForms.push(init.body);
      }
      return new Response("  plain transcript text \n", {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      });
    }) as unknown as typeof fetch;

    const text = await transcribeOpenAiAudio({
      baseUrl: "https://stt.example.com/v1",
      apiKey: "sk-stt-12345678",
      model: "whisper-1",
      language: "   ",
      blob: new Blob(["audio-bytes"], { type: "audio/webm" }),
      fetchImpl,
    });

    assert.equal(text, "plain transcript text");
    assert.equal(capturedForms.length, 1);
    assert.equal(capturedForms[0].has("language"), false);
  });

  it("formats 401 and 403 errors with structured status", async () => {
    for (const status of [401, 403]) {
      const fetchImpl: typeof fetch = (async () =>
        new Response("Bearer sk-secret12345678 rejected", {
          status,
        })) as unknown as typeof fetch;

      await assert.rejects(
        () =>
          transcribeOpenAiAudio({
            baseUrl: "https://stt.example.com/v1",
            apiKey: "sk-secret12345678",
            model: "whisper-1",
            blob: new Blob(["audio"], { type: "audio/webm" }),
            fetchImpl,
          }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal((err as Error & { status?: number }).status, status);
          assert.equal(
            err.message,
            `Transcription API rejected your key (HTTP ${status}). Check Settings.`,
          );
          return true;
        },
      );
    }
  });

  it("forwards bounded prompt in multipart FormData when provided and omits it when empty", async () => {
    const capturedForms: FormData[] = [];
    const fetchImpl: typeof fetch = (async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      assert.ok(init?.body instanceof FormData);
      capturedForms.push(init.body);
      return new Response(JSON.stringify({ text: "Stripe gRPC" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await transcribeOpenAiAudio({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      model: "gpt-transcribe",
      prompt: "Key terms: Stripe, gRPC, PostgreSQL",
      blob: new Blob(["audio-bytes"], { type: "audio/webm" }),
      fetchImpl,
    });

    await transcribeOpenAiAudio({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test-12345678",
      model: "gpt-transcribe",
      prompt: "   ",
      blob: new Blob(["audio-bytes"], { type: "audio/webm" }),
      fetchImpl,
    });

    assert.equal(capturedForms.length, 2);
    assert.equal(
      capturedForms[0].get("prompt"),
      "Key terms: Stripe, gRPC, PostgreSQL",
    );
    assert.equal(capturedForms[1].has("prompt"), false);
  });

  it("persists customVocabulary and autoExtractVocabulary without clearing saved API keys", () => {
    const initial = mergeByokPartial(
      {},
      {
        sttProvider: "deepgram",
        deepgram: {
          token: "dg-secret-key-4a9f",
          baseUrl: "https://api.deepgram.com",
          model: "nova-3",
        },
        openai: {
          token: "sk-secret-key-1234",
          baseUrl: "https://api.openai.com/v1",
          modelName: "gpt-4o",
        },
      },
    );
    assert.equal(initial.ok, true);
    if (!initial.ok) return;

    const defaultStatus = buildMaskedByokStatus(initial.next, true);
    assert.deepEqual(defaultStatus.customVocabulary, []);
    assert.equal(defaultStatus.autoExtractVocabulary, true);

    const updated = mergeByokPartial(initial.next, {
      customVocabulary: ["Snowflake", "snowflake", "GraphQL", "OAuth2\n"],
      autoExtractVocabulary: false,
    });
    assert.equal(updated.ok, true);
    if (!updated.ok) return;

    assert.equal(updated.next.deepgram?.token, "dg-secret-key-4a9f");
    assert.equal(updated.next.openai?.token, "sk-secret-key-1234");
    assert.deepEqual(updated.next.customVocabulary, [
      "Snowflake",
      "GraphQL",
      "OAuth2",
    ]);
    assert.equal(updated.next.autoExtractVocabulary, false);

    const status = buildMaskedByokStatus(updated.next, true);
    assert.deepEqual(status.customVocabulary, [
      "Snowflake",
      "GraphQL",
      "OAuth2",
    ]);
    assert.equal(status.autoExtractVocabulary, false);
    assert.equal(status.deepgram?.tokenLast4, "4a9f");
    assert.equal(status.openai?.tokenLast4, "1234");
  });

  it("scrubs secrets and attaches status on non-auth HTTP errors", async () => {
    const fetchImpl: typeof fetch = (async () =>
      new Response(
        "Upstream failed for Bearer sk-secret12345678 with key sk-other98765432",
        { status: 502 },
      )) as unknown as typeof fetch;

    await assert.rejects(
      () =>
        transcribeOpenAiAudio({
          baseUrl: "https://stt.example.com/v1",
          apiKey: "sk-secret12345678",
          model: "whisper-1",
          blob: new Blob(["audio"], { type: "audio/webm" }),
          fetchImpl,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal((err as Error & { status?: number }).status, 502);
        assert.match(err.message, /^Transcription error \(HTTP 502\): /);
        assert.match(err.message, /\[redacted-bearer\]/);
        assert.match(err.message, /\[redacted-key\]/);
        assert.ok(!err.message.includes("sk-secret12345678"));
        assert.ok(!err.message.includes("sk-other98765432"));
        return true;
      },
    );
  });
});
