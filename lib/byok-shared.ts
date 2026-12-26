import type { ByokRuntime, ByokStatus, SttProvider } from "@/electron";
import * as shared from "./byok-shared.mjs";

export const DEFAULT_OPENAI_BASE_URL: string = shared.DEFAULT_OPENAI_BASE_URL;
export const DEFAULT_OPENAI_STT_MODEL: string = shared.DEFAULT_OPENAI_STT_MODEL;
export const SSE_BUFFER_MAX: number = shared.SSE_BUFFER_MAX;

export const scrubSecrets: (msg: string) => string = shared.scrubSecrets;
export const sanitizeApiKey: (raw: unknown) => string = shared.sanitizeApiKey;
export const safeHost: (url: string) => string = shared.safeHost;
export const validateHttpUrl: (raw: string) => boolean = shared.validateHttpUrl;
export const normalizeUrlOrigin: (raw: string) => string =
  shared.normalizeUrlOrigin;
export const normalizeBasePath: (pathname: string) => string =
  shared.normalizeBasePath;
export const isLoopbackHost: (hostname: string) => boolean =
  shared.isLoopbackHost;
export const matchesHttpBaseUrl: (
  candidateUrl: string,
  storedBaseUrl: string,
) => boolean = shared.matchesHttpBaseUrl;
export const validateHttpOrWsUrl: (raw: string) => boolean =
  shared.validateHttpOrWsUrl;
export const joinOpenAiUrl: (base: string, suffix: string) => string =
  shared.joinOpenAiUrl;
export const buildDeepgramProjectsUrl: (base: string) => string =
  shared.buildDeepgramProjectsUrl;
export const isOpenRouterHost: (baseUrl: string) => boolean =
  shared.isOpenRouterHost;
export const inferProviderName: (baseUrl: string) => string =
  shared.inferProviderName;
export const formatProviderHttpError: (
  status: number,
  rawBody: string,
) => string = shared.formatProviderHttpError;
export const resolveSttProvider: (cfg: ByokRuntime) => SttProvider =
  shared.resolveSttProvider;
export const buildMaskedByokStatus: (
  cfg: ByokRuntime,
  encryptionAvailable: boolean,
) => ByokStatus = shared.buildMaskedByokStatus;
export const mergeByokPartial = shared.mergeByokPartial as (
  current: ByokRuntime,
  partial: unknown,
) => { ok: true; next: ByokRuntime } | { ok: false; error: string };
