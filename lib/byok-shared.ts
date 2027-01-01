import type {
  ByokRuntime,
  ByokStatus,
  ReasoningEffort,
  SttProvider,
} from "@/electron";
import * as shared from "./byok-shared.mjs";

export const DEFAULT_OPENAI_BASE_URL: string = shared.DEFAULT_OPENAI_BASE_URL;
export const DEFAULT_OPENAI_STT_MODEL: string = shared.DEFAULT_OPENAI_STT_MODEL;
export const SSE_BUFFER_MAX: number = shared.SSE_BUFFER_MAX;
export const CONNECTION_TEST_TIMEOUT_MS: number =
  shared.CONNECTION_TEST_TIMEOUT_MS;
export const TOKEN_PARAM_CACHE_MAX: number = shared.TOKEN_PARAM_CACHE_MAX;

export type TokenParamMode = "max_completion_tokens" | "max_tokens" | "none";
export type TokenParamField = "max_completion_tokens" | "max_tokens" | null;

export interface FetchWithTokenParamFallbackOptions {
  url: string;
  model: string;
  maxTokens?: number;
  send: (tokenField: TokenParamField) => Promise<Response>;
}

export interface FetchWithTokenParamFallbackResult {
  response: Response;
  errorText?: string;
  tokenParamMode?: TokenParamMode;
}

export interface StreamOpenAiChatCompletionOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: unknown[];
  onDelta: (delta: string) => void;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
  redirect?: RequestRedirect;
  fetchImpl?: typeof fetch;
}

export interface TranscribeOpenAiAudioOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  blob: Blob;
  fileName?: string;
  language?: string;
  prompt?: string;
  signal?: AbortSignal;
  redirect?: RequestRedirect;
  fetchImpl?: typeof fetch;
}

export interface ProbeConnectionResult {
  ok: boolean;
  status?: number;
  latencyMs?: number;
  message: string;
}

export interface ProbeOpenAiChatConnectionOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  redirect?: RequestRedirect;
  fetchImpl?: typeof fetch;
}

export interface ProbeSttConnectionOptions {
  provider: SttProvider;
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  redirect?: RequestRedirect;
  fetchImpl?: typeof fetch;
}

export const getCachedTokenParamMode: (
  completionsUrl: string,
  model: string,
) => TokenParamMode | undefined = shared.getCachedTokenParamMode;
export const setCachedTokenParamMode: (
  completionsUrl: string,
  model: string,
  mode: TokenParamMode,
) => void = shared.setCachedTokenParamMode;
export const clearTokenParamCache: () => void = shared.clearTokenParamCache;
export const fetchWithTokenParamFallback =
  shared.fetchWithTokenParamFallback as (
    options: FetchWithTokenParamFallbackOptions,
  ) => Promise<FetchWithTokenParamFallbackResult>;
export const streamOpenAiChatCompletion = shared.streamOpenAiChatCompletion as (
  options: StreamOpenAiChatCompletionOptions,
) => Promise<void>;
export const transcribeOpenAiAudio = shared.transcribeOpenAiAudio as (
  options: TranscribeOpenAiAudioOptions,
) => Promise<string>;
export const probeOpenAiChatConnection = shared.probeOpenAiChatConnection as (
  options: ProbeOpenAiChatConnectionOptions,
) => Promise<ProbeConnectionResult>;
export const probeSttConnection = shared.probeSttConnection as (
  options: ProbeSttConnectionOptions,
) => Promise<ProbeConnectionResult>;

export const scrubSecrets: (msg: string) => string = shared.scrubSecrets;
export const sanitizeApiKey: (raw: unknown) => string = shared.sanitizeApiKey;
export const safeHost: (url: string) => string = shared.safeHost;
export const validateHttpUrl: (raw: string) => boolean = shared.validateHttpUrl;
export const normalizeUrlOrigin: (raw: string) => string =
  shared.normalizeUrlOrigin;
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
export const inferProviderName: (baseUrl: string) => string =
  shared.inferProviderName;
export const formatProviderHttpError: (
  status: number,
  rawBody: string,
) => string = shared.formatProviderHttpError;
export const resolveSttProvider: (cfg: ByokRuntime) => SttProvider =
  shared.resolveSttProvider;
export const normalizeCustomVocabulary: (raw: unknown) => string[] =
  shared.normalizeCustomVocabulary;
export const buildMaskedByokStatus: (
  cfg: ByokRuntime,
  encryptionAvailable: boolean,
) => ByokStatus = shared.buildMaskedByokStatus;
export const mergeByokPartial = shared.mergeByokPartial as (
  current: ByokRuntime,
  partial: unknown,
) => { ok: true; next: ByokRuntime } | { ok: false; error: string };
