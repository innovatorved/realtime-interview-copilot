"use client";

import type {
  ByokTestLlmArgs,
  ByokTestLlmResult,
  ByokTestSttArgs,
  ByokTestSttResult,
} from "@/electron";
import { scrubSecrets } from "@/lib/api-errors";
import {
  buildDeepgramProjectsUrl,
  formatProviderHttpError,
  joinOpenAiUrl,
  sanitizeApiKey,
  validateHttpOrWsUrl,
  validateHttpUrl,
} from "@/lib/byok-shared";

const CONNECTION_TEST_TIMEOUT_MS = 15_000;

export async function testSttConnection(
  args: ByokTestSttArgs,
): Promise<ByokTestSttResult> {
  const provider = args.provider === "deepgram" ? "deepgram" : "openai";
  const baseUrl = args.baseUrl.trim();
  const apiKey = sanitizeApiKey(args.apiKey);

  if (typeof window !== "undefined" && window.electronAPI?.byok?.testStt) {
    try {
      const res = await window.electronAPI.byok.testStt({
        provider,
        baseUrl,
        apiKey: apiKey || args.apiKey,
        model: args.model,
        useLlmKey: args.useLlmKey,
      });
      return {
        ...res,
        message: scrubSecrets(res.message),
      };
    } catch (err) {
      return {
        ok: false,
        message: scrubSecrets(
          err instanceof Error ? err.message : String(err),
        ),
      };
    }
  }

  const urlValid =
    provider === "deepgram"
      ? validateHttpOrWsUrl(baseUrl)
      : validateHttpUrl(baseUrl);
  if (!apiKey || !urlValid) {
    return {
      ok: false,
      message:
        provider === "deepgram"
          ? "Deepgram Base URL and API key are required."
          : "OpenAI STT Base URL and API key are required.",
    };
  }

  const targetUrl =
    provider === "deepgram"
      ? buildDeepgramProjectsUrl(baseUrl)
      : joinOpenAiUrl(baseUrl, "/models");
  const authHeader =
    provider === "deepgram" ? `Token ${apiKey}` : `Bearer ${apiKey}`;

  const controller = new AbortController();
  const timeout = window.setTimeout(
    () => controller.abort(),
    CONNECTION_TEST_TIMEOUT_MS,
  );
  const started = performance.now();

  try {
    const res = await fetch(targetUrl, {
      method: "GET",
      headers: {
        Authorization: authHeader,
      },
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, Math.round(performance.now() - started));

    if (res.ok) {
      return {
        ok: true,
        status: res.status,
        latencyMs,
        message: `Connected (${latencyMs}ms)`,
      };
    }

    const errBody = await res.text().catch(() => "");
    return {
      ok: false,
      status: res.status,
      latencyMs,
      message: scrubSecrets(formatProviderHttpError(res.status, errBody)),
    };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    const msg =
      err instanceof Error && err.name === "AbortError"
        ? "Speech-to-text connection test timed out after 15s."
        : err instanceof Error
          ? err.message
          : String(err);
    return {
      ok: false,
      latencyMs,
      message: scrubSecrets(msg) || "Failed to reach speech-to-text provider.",
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function testLlmConnection(
  args: ByokTestLlmArgs,
): Promise<ByokTestLlmResult> {
  const baseUrl = args.baseUrl.trim();
  const model = args.model.trim();
  const apiKey = sanitizeApiKey(args.apiKey);

  if (typeof window !== "undefined" && window.electronAPI?.byok?.testLlm) {
    try {
      const res = await window.electronAPI.byok.testLlm({
        baseUrl,
        apiKey: apiKey || args.apiKey,
        model,
        providerId: args.providerId,
      });
      return {
        ...res,
        message: scrubSecrets(res.message),
      };
    } catch (err) {
      return {
        ok: false,
        message: scrubSecrets(
          err instanceof Error ? err.message : String(err),
        ),
      };
    }
  }

  if (!apiKey || !model || !validateHttpUrl(baseUrl)) {
    return {
      ok: false,
      message: "Base URL, API key, and model name are required.",
    };
  }

  const url = joinOpenAiUrl(baseUrl, "/chat/completions");
  const controller = new AbortController();
  const timeout = window.setTimeout(
    () => controller.abort(),
    CONNECTION_TEST_TIMEOUT_MS,
  );
  const started = performance.now();

  const doPost = (includeMaxTokens: boolean) =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with OK." }],
        ...(includeMaxTokens ? { max_completion_tokens: 16 } : {}),
        stream: false,
      }),
      signal: controller.signal,
    });

  try {
    let res = await doPost(true);
    if (res.status === 400) {
      const errBody = await res.text().catch(() => "");
      if (errBody.toLowerCase().includes("max_completion_tokens")) {
        res = await doPost(false);
      } else {
        const latencyMs = Math.max(0, Math.round(performance.now() - started));
        return {
          ok: false,
          status: res.status,
          latencyMs,
          message: scrubSecrets(formatProviderHttpError(res.status, errBody)),
        };
      }
    }

    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    if (res.ok) {
      return {
        ok: true,
        status: res.status,
        latencyMs,
        message: `Connected (${latencyMs}ms)`,
      };
    }

    const errBody = await res.text().catch(() => "");
    return {
      ok: false,
      status: res.status,
      latencyMs,
      message: scrubSecrets(formatProviderHttpError(res.status, errBody)),
    };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    const msg =
      err instanceof Error && err.name === "AbortError"
        ? "Connection test timed out after 15s."
        : err instanceof Error
          ? err.message
          : String(err);
    return {
      ok: false,
      latencyMs,
      message: scrubSecrets(msg) || "Failed to reach LLM provider.",
    };
  } finally {
    window.clearTimeout(timeout);
  }
}
