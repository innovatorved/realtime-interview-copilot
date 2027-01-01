export type ScreenAccessStatus =
  | "not-determined"
  | "granted"
  | "denied"
  | "restricted"
  | "unknown";

export type ScreenCaptureTarget = "preference" | "overlay";

export interface ScreenCaptureOptions {
  target?: ScreenCaptureTarget;
}

export type ScreenCaptureResult =
  | {
      success: true;
      dataUrl: string;
      contentProtectionEnabled?: boolean;
      capturedDisplayId?: number | null;
      overlayDisplayId?: number | null;
      capturedOverlayDisplay?: boolean;
    }
  | { success: false; error: string };

export type CaptureDisplayPreference =
  | "cursor"
  | "overlay"
  | `display:${number}`;

export interface DisplayInfo {
  id: number;
  label: string;
  width: number;
  height: number;
  isPrimary: boolean;
  isOverlayDisplay: boolean;
}

export interface ScreenDisplaysState {
  preference: CaptureDisplayPreference;
  effectivePreference: CaptureDisplayPreference;
  displays: DisplayInfo[];
}

export interface WindowStealthStatus {
  contentProtectionEnabled: boolean;
  platform: string;
  skipTaskbar: boolean;
}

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
export type ReasoningEffort =
  | "off"
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export interface DeepgramKeys {
  token: string;
  baseUrl: string;
  model?: string;
  language?: string;
}

export interface OpenAIKeys {
  token: string;
  baseUrl: string;
  modelName: string;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
}

export interface SavedLlmProvider extends OpenAIKeys {
  id: string;
  name: string;
}

export interface SavedLlmProviderStatus {
  id: string;
  name: string;
  tokenMasked?: string;
  tokenLast4: string;
  baseUrl: string;
  host: string;
  modelName: string;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
}

export interface LlmProviderUpsertPayload {
  id?: string;
  name?: string;
  token?: string;
  baseUrl: string;
  modelName: string;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
  setActive?: boolean;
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
  llmProviders?: SavedLlmProvider[];
  activeLlmProviderId?: string;
  openaiStt?: OpenAISttKeys;
  customVocabulary?: string[];
  autoExtractVocabulary?: boolean;
}

export interface ByokSetPayload {
  sttProvider?: SttProvider;
  deepgram?: DeepgramKeys | null;
  openai?: OpenAIKeys | null;
  llmProvider?: LlmProviderUpsertPayload;
  activeLlmProviderId?: string;
  removeLlmProviderId?: string;
  openaiStt?: OpenAISttKeys | null;
  customVocabulary?: string[];
  autoExtractVocabulary?: boolean;
}

export interface ByokStatus {
  sttProvider: SttProvider;
  deepgram: {
    tokenMasked?: string;
    tokenLast4: string;
    baseUrl: string;
    host: string;
    model?: string;
    language?: string;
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
  llmProviders: SavedLlmProviderStatus[];
  activeLlmProviderId: string | null;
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
  customVocabulary?: string[];
  autoExtractVocabulary?: boolean;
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
  providerId?: string;
  reasoningEffort?: ReasoningEffort;
}

export interface ByokTestLlmResult {
  ok: boolean;
  status?: number;
  latencyMs?: number;
  message: string;
}

export interface ByokTestSttArgs {
  provider: SttProvider;
  baseUrl: string;
  apiKey: string;
  model?: string;
  useLlmKey?: boolean;
}

export interface ByokTestSttResult {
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
  prompt?: string;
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
  | "solve-ask"
  | "clear-ask-screenshots"
  | "toggle-ask-mic"
  | "toggle-transcription"
  | "toggle-system-audio"
  | "toggle-mic-audio"
  | "toggle-read-aloud"
  | "toggle-visibility"
  | "toggle-stealth"
  | "scroll-up"
  | "scroll-down"
  | "move-window-up"
  | "move-window-down"
  | "move-window-left"
  | "move-window-right";

export interface GlobalShortcutEntry {
  action: GlobalShortcutAction;
  accelerator: string;
  defaultAccelerator: string;
  isCustom: boolean;
  label: string;
  description: string;
  registered: boolean;
}

export interface GlobalShortcutsStatus {
  enabled: boolean;
  shortcuts: GlobalShortcutEntry[];
}

export type GlobalShortcutUpdateResult =
  | { ok: true; status: GlobalShortcutsStatus }
  | {
      ok: false;
      error: string;
      conflictAction?: GlobalShortcutAction;
      status: GlobalShortcutsStatus;
    };
