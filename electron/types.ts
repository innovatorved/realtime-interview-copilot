export type ScreenAccessStatus =
  | "not-determined"
  | "granted"
  | "denied"
  | "restricted"
  | "unknown";

export type ScreenCaptureResult =
  | { success: true; dataUrl: string }
  | { success: false; error: string };

export type UpdaterStatusPayload =
  | { type: "idle" }
  | { type: "checking" }
  | { type: "available"; version: string; manualOnly?: boolean }
  | { type: "not-available"; version: string }
  | {
      type: "downloading";
      version?: string;
      percent: number;
      transferred?: number;
      total?: number;
      bytesPerSecond?: number;
    }
  | { type: "downloaded"; version: string }
  | { type: "error"; message: string };

export type SttProvider = "openai" | "deepgram";
export type ReasoningEffort = "off" | "low" | "medium" | "high";

export interface DeepgramKeys {
  token: string;
  baseUrl: string;
  model?: string;
}

export interface OpenAIKeys {
  token: string;
  baseUrl: string;
  modelName: string;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
}

export interface OpenAISttKeys {
  useLlmKey: boolean;
  token?: string;
  baseUrl?: string;
  model?: string;
  language?: string;
}

export interface ByokRuntime {
  sttProvider?: SttProvider;
  deepgram?: DeepgramKeys;
  openai?: OpenAIKeys;
  openaiStt?: OpenAISttKeys;
}

export interface ByokSetPayload {
  sttProvider?: SttProvider;
  deepgram?: DeepgramKeys | null;
  openai?: OpenAIKeys | null;
  openaiStt?: OpenAISttKeys | null;
}

export interface ByokStatus {
  sttProvider: SttProvider;
  deepgram: {
    tokenMasked?: string;
    tokenLast4: string;
    baseUrl: string;
    host: string;
    model?: string;
  } | null;
  openai: {
    tokenMasked?: string;
    tokenLast4: string;
    baseUrl: string;
    host: string;
    modelName: string;
    maxTokens?: number;
    reasoningEffort?: ReasoningEffort;
  } | null;
  openaiStt: {
    useLlmKey: boolean;
    effectiveKeyConfigured: boolean;
    tokenMasked?: string;
    tokenLast4?: string;
    baseUrl: string;
    host: string;
    model: string;
    language?: string;
  } | null;
  encryptionAvailable: boolean;
}

export interface ByokChatChunk {
  streamId: string;
  delta?: string;
  done?: boolean;
  error?: string;
}

export interface ByokChatStreamArgs {
  streamId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: unknown[];
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
}

export interface ByokTestLlmArgs {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface ByokTestLlmResult {
  ok: boolean;
  status?: number;
  latencyMs?: number;
  message: string;
}

export interface ByokTranscribeAudioArgs {
  baseUrl: string;
  apiKey: string;
  model: string;
  language?: string;
  audioBytes: Uint8Array;
  mimeType: string;
  fileName: string;
}

export type ByokWsProvider = "deepgram" | "openai-realtime";

export interface ByokWsOpenArgs {
  wsId: string;
  provider: ByokWsProvider;
  url: string;
}

export interface ByokWsSendArgs {
  wsId: string;
  data: string | Uint8Array | ArrayBuffer;
}

export interface ByokWsEvent {
  wsId: string;
  type: "open" | "message" | "error" | "close";
  data?: string;
  error?: string;
  code?: number;
  reason?: string;
}

export type GlobalShortcutAction =
  | "generate-answer"
  | "generate-summary"
  | "capture-and-ask"
  | "toggle-ask-mic"
  | "toggle-transcription"
  | "toggle-visibility"
  | "toggle-click-through"
  | "toggle-stealth"
  | "scroll-up"
  | "scroll-down";

export interface GlobalShortcutEntry {
  action: GlobalShortcutAction;
  accelerator: string;
  label: string;
  description: string;
  registered: boolean;
}

export interface GlobalShortcutsStatus {
  enabled: boolean;
  shortcuts: GlobalShortcutEntry[];
}
