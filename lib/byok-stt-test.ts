"use client";

import type {
  ByokTestLlmArgs,
  ByokTestLlmResult,
  ByokTestSttArgs,
  ByokTestSttResult,
} from "@/electron";
import { scrubSecrets } from "@/lib/api-errors";
import {
  probeOpenAiChatConnection,
  probeSttConnection,
  sanitizeApiKey,
} from "@/lib/byok-shared";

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
        message: scrubSecrets(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  return probeSttConnection({
    provider,
    baseUrl,
    apiKey,
  });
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
        reasoningEffort: args.reasoningEffort,
      });
      return {
        ...res,
        message: scrubSecrets(res.message),
      };
    } catch (err) {
      return {
        ok: false,
        message: scrubSecrets(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  return probeOpenAiChatConnection({
    baseUrl,
    apiKey,
    model,
    reasoningEffort: args.reasoningEffort,
  });
}
