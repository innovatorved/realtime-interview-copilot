// Global type definitions for Electron API

import type {
  ByokChatChunk,
  ByokChatStreamArgs,
  ByokRuntime,
  ByokSetPayload,
  ByokStatus,
  ByokTestLlmArgs,
  ByokTestLlmResult,
  ByokTranscribeAudioArgs,
  DeepgramKeys,
  OpenAIKeys,
  OpenAISttKeys,
  ReasoningEffort,
  ScreenAccessStatus,
  ScreenCaptureResult,
  SttProvider,
  UpdaterStatusPayload,
} from "./electron/types";

export type {
  ByokChatChunk,
  ByokChatStreamArgs,
  ByokRuntime,
  ByokSetPayload,
  ByokStatus,
  ByokTestLlmArgs,
  ByokTestLlmResult,
  ByokTranscribeAudioArgs,
  DeepgramKeys,
  OpenAIKeys,
  OpenAISttKeys,
  ReasoningEffort,
  SttProvider,
};

export interface ElectronAPI {
  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  windowAlwaysOnTop: (flag: boolean) => Promise<boolean>;
  windowIsAlwaysOnTop: () => Promise<boolean>;
  windowIsVisibleOnAllWorkspaces?: () => Promise<boolean>;
  windowSetVisibleOnAllWorkspaces?: (flag: boolean) => Promise<boolean>;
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
  windowGetPosition?: () => Promise<[number, number]>;
  windowSetPosition?: (x: number, y: number) => Promise<void>;
  onWindowStealthChanged?: (callback: (stealth: boolean) => void) => () => void;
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
  updaterGetStatus?: () => Promise<UpdaterStatusPayload>;
  updaterCheck?: () => Promise<UpdaterStatusPayload | void>;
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
    set: (
      partial: ByokSetPayload,
    ) => Promise<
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
