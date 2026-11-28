// Global type definitions for Electron API

type ScreenAccessStatus =
  | "not-determined"
  | "granted"
  | "denied"
  | "restricted"
  | "unknown";

type ScreenCaptureResult =
  | { success: true; dataUrl: string }
  | { success: false; error: string };

type UpdaterStatusPayload =
  | { type: "idle" }
  | { type: "checking" }
  | { type: "available"; version: string }
  | { type: "not-available"; version: string }
  | { type: "downloading"; percent: number }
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

export interface ElectronAPI {
  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  windowAlwaysOnTop: (flag: boolean) => Promise<boolean>;
  windowIsAlwaysOnTop: () => Promise<boolean>;
  windowIsMaximized: () => Promise<boolean>;
  windowSetSize: (width: number, height: number) => Promise<void>;
  windowSetResizable: (resizable: boolean) => Promise<boolean>;
  /**
   * Toggle Electron's `setIgnoreMouseEvents` so the (mostly transparent)
   * compact overlay can pass clicks through to the app behind. Pass
   * `{ forward: true }` so mousemove events still reach the renderer,
   * which is what lets it detect the cursor entering an interactive
   * region and flip back to non-ignored.
   */
  windowSetIgnoreMouseEvents?: (
    ignore: boolean,
    options?: { forward?: boolean },
  ) => Promise<void>;
  windowFocus?: () => Promise<void>;
  windowSetFocusable?: (focusable: boolean) => Promise<boolean>;
  onWindowFocus?: (callback: () => void) => () => void;
  appRelaunch: () => Promise<void>;
  openExternal?: (url: string) => Promise<boolean>;
  onAuthCallback?: (
    callback: (payload: {
      ticket?: string | null;
      error?: string | null;
    }) => void,
  ) => () => void;
  updaterGetVersion?: () => Promise<string>;
  updaterCheck?: () => Promise<void>;
  updaterInstall?: () => Promise<void>;
  onUpdaterStatus?: (
    callback: (status: UpdaterStatusPayload) => void,
  ) => () => void;
  platform: string;
  screen: {
    getAccess: () => Promise<ScreenAccessStatus>;
    openSettings: () => Promise<boolean>;
    triggerPrompt: () => Promise<ScreenAccessStatus>;
    capture: () => Promise<ScreenCaptureResult>;
    onCaptureAndAsk: (callback: () => void) => () => void;
  };
  byok: {
    getStatus: () => Promise<ByokStatus>;
    getRuntime: () => Promise<ByokRuntime>;
    set: (partial: {
      sttProvider?: SttProvider;
      deepgram?: DeepgramKeys | null;
      openai?: OpenAIKeys | null;
      openaiStt?: OpenAISttKeys | null;
    }) => Promise<
      { ok: true; status: ByokStatus } | { ok: false; error: string }
    >;
    clear: () => Promise<{ ok: true }>;
    chatStream: (
      args: ByokChatStreamArgs,
    ) => Promise<
      { ok: true } | { ok: false; error: string; aborted?: boolean }
    >;
    chatAbort: (streamId: string) => Promise<{ ok: true }>;
    onChatChunk: (cb: (chunk: ByokChatChunk) => void) => () => void;
    testLlm: (args: ByokTestLlmArgs) => Promise<ByokTestLlmResult>;
    transcribeAudio: (
      args: ByokTranscribeAudioArgs,
    ) => Promise<{ text: string }>;
  };
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};
