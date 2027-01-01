// Global type definitions for Electron API

import type {
  ByokChatChunk,
  ByokChatStreamArgs,
  ByokRuntime,
  ByokSetPayload,
  ByokStatus,
  ByokTestLlmArgs,
  ByokTestLlmResult,
  ByokTestSttArgs,
  ByokTestSttResult,
  ByokTranscribeAudioArgs,
  ByokWsEvent,
  ByokWsOpenArgs,
  ByokWsSendArgs,
  CaptureDisplayPreference,
  DeepgramKeys,
  DisplayInfo,
  GlobalShortcutAction,
  GlobalShortcutEntry,
  GlobalShortcutsStatus,
  GlobalShortcutUpdateResult,
  LlmProviderUpsertPayload,
  OpenAIKeys,
  OpenAISttKeys,
  ReasoningEffort,
  SavedLlmProvider,
  SavedLlmProviderStatus,
  ScreenAccessStatus,
  ScreenCaptureOptions,
  ScreenCaptureResult,
  ScreenCaptureTarget,
  ScreenDisplaysState,
  SttProvider,
  UpdaterStatusPayload,
  WindowStealthStatus,
} from "./electron/types";

export type {
  ByokRuntime,
  ByokSetPayload,
  ByokStatus,
  CaptureDisplayPreference,
  ByokTestLlmArgs,
  ByokTestLlmResult,
  ByokTestSttArgs,
  ByokTestSttResult,
  DeepgramKeys,
  DisplayInfo,
  GlobalShortcutAction,
  GlobalShortcutEntry,
  GlobalShortcutsStatus,
  GlobalShortcutUpdateResult,
  LlmProviderUpsertPayload,
  OpenAIKeys,
  OpenAISttKeys,
  ReasoningEffort,
  SavedLlmProvider,
  SavedLlmProviderStatus,
  ScreenAccessStatus,
  ScreenCaptureOptions,
  ScreenCaptureResult,
  ScreenCaptureTarget,
  ScreenDisplaysState,
  SttProvider,
  UpdaterStatusPayload,
  WindowStealthStatus,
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
  windowIsStealth?: () => Promise<boolean>;
  windowGetStealthStatus?: () => Promise<WindowStealthStatus>;
  windowSetSkipTaskbar?: (flag: boolean) => Promise<boolean>;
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
      state?: string | null;
      error?: string | null;
    }) => void,
  ) => () => void;
  updaterGetVersion?: () => Promise<string>;
  updaterGetStatus?: () => Promise<UpdaterStatusPayload>;
  updaterCheck?: () => Promise<UpdaterStatusPayload>;
  updaterInstall?: () => Promise<void>;
  onUpdaterStatus?: (
    callback: (status: UpdaterStatusPayload) => void,
  ) => () => void;
  platform: string;
  screen: {
    getAccess: () => Promise<ScreenAccessStatus>;
    openSettings: () => Promise<boolean>;
    triggerPrompt: () => Promise<ScreenAccessStatus>;
    capture: (options?: ScreenCaptureOptions) => Promise<ScreenCaptureResult>;
    onCaptureAndAsk: (callback: () => void) => () => void;
    getDisplays?: () => Promise<ScreenDisplaysState>;
    setCaptureDisplay?: (
      preference: CaptureDisplayPreference,
    ) => Promise<ScreenDisplaysState>;
    onDisplaysChanged?: (
      callback: (state: ScreenDisplaysState) => void,
    ) => () => void;
  };
  shortcuts?: {
    getStatus: () => Promise<GlobalShortcutsStatus>;
    setEnabled: (enabled: boolean) => Promise<GlobalShortcutsStatus>;
    reregister: () => Promise<GlobalShortcutsStatus>;
    setShortcut?: (
      action: GlobalShortcutAction,
      accelerator: string,
    ) => Promise<GlobalShortcutUpdateResult>;
    resetShortcut?: (
      action: GlobalShortcutAction,
    ) => Promise<GlobalShortcutUpdateResult>;
    resetAll?: () => Promise<GlobalShortcutsStatus>;
    setRecording?: (recording: boolean) => Promise<void>;
    onAction: (callback: (action: GlobalShortcutAction) => void) => () => void;
    onStatusChanged: (
      callback: (status: GlobalShortcutsStatus) => void,
    ) => () => void;
  };
  byok: {
    getStatus: () => Promise<ByokStatus>;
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
    testStt: (args: ByokTestSttArgs) => Promise<ByokTestSttResult>;
    transcribeAudio: (
      args: ByokTranscribeAudioArgs,
    ) => Promise<{ text: string }>;
    wsOpen: (
      args: ByokWsOpenArgs,
    ) => Promise<{ ok: true } | { ok: false; error: string }>;
    wsSend: (args: ByokWsSendArgs) => void;
    wsClose: (
      wsId: string,
      code?: number,
      reason?: string,
    ) => Promise<{ ok: true }>;
    onWsEvent: (cb: (ev: ByokWsEvent) => void) => () => void;
  };
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
