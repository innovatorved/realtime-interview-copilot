import { contextBridge, ipcRenderer } from "electron";

import type {
  ByokChatChunk,
  ByokChatStreamArgs,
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
  GlobalShortcutAction,
  GlobalShortcutsStatus,
  GlobalShortcutUpdateResult,
  ScreenAccessStatus,
  ScreenCaptureOptions,
  ScreenCaptureResult,
  ScreenDisplaysState,
  UpdaterStatusPayload,
  WindowStealthStatus,
} from "./types";

contextBridge.exposeInMainWorld("electronAPI", {
  windowMinimize: () => ipcRenderer.invoke("window-minimize"),
  windowMaximize: () => ipcRenderer.invoke("window-maximize"),
  windowClose: () => ipcRenderer.invoke("window-close"),
  windowAlwaysOnTop: (flag: boolean) =>
    ipcRenderer.invoke("window-always-on-top", flag),
  windowIsAlwaysOnTop: () => ipcRenderer.invoke("window-is-always-on-top"),
  windowIsVisibleOnAllWorkspaces: (): Promise<boolean> =>
    ipcRenderer.invoke("window-is-visible-on-all-workspaces"),
  windowSetVisibleOnAllWorkspaces: (flag: boolean): Promise<boolean> =>
    ipcRenderer.invoke("window-set-visible-on-all-workspaces", flag),
  windowIsMaximized: () => ipcRenderer.invoke("window-is-maximized"),
  windowSetSize: (width: number, height: number) =>
    ipcRenderer.invoke("window-set-size", width, height),
  windowSetResizable: (resizable: boolean) =>
    ipcRenderer.invoke("window-set-resizable", resizable),
  windowSetIgnoreMouseEvents: (
    ignore: boolean,
    options?: { forward?: boolean },
  ) => ipcRenderer.invoke("window-set-ignore-mouse-events", ignore, options),
  windowIsStealth: (): Promise<boolean> =>
    ipcRenderer.invoke("window-is-stealth"),
  windowGetStealthStatus: (): Promise<WindowStealthStatus> =>
    ipcRenderer.invoke("window-get-stealth-status"),
  windowSetSkipTaskbar: (flag: boolean): Promise<boolean> =>
    ipcRenderer.invoke("window-set-skip-taskbar", flag),
  windowSetFocusable: (focusable: boolean) =>
    ipcRenderer.invoke("window-set-focusable", focusable),
  windowGetPosition: (): Promise<[number, number]> =>
    ipcRenderer.invoke("window-get-position"),
  windowSetPosition: (x: number, y: number): Promise<void> =>
    ipcRenderer.invoke("window-set-position", x, y),
  onWindowStealthChanged: (callback: (stealth: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, stealth: boolean) =>
      callback(stealth);
    ipcRenderer.on("window:stealth-changed", handler);
    return () => ipcRenderer.removeListener("window:stealth-changed", handler);
  },
  onWindowFocus: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on("window:focus", handler);
    return () => ipcRenderer.removeListener("window:focus", handler);
  },
  appRelaunch: () => ipcRenderer.invoke("app-relaunch"),
  openExternal: (url: string): Promise<boolean> =>
    ipcRenderer.invoke("app:open-external", url),
  onAuthCallback: (
    callback: (payload: {
      ticket?: string | null;
      state?: string | null;
      error?: string | null;
    }) => void,
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        ticket?: string | null;
        state?: string | null;
        error?: string | null;
      },
    ) => callback(payload);
    ipcRenderer.on("auth:deep-link-callback", handler);
    return () => ipcRenderer.removeListener("auth:deep-link-callback", handler);
  },
  updaterGetVersion: () => ipcRenderer.invoke("updater:get-version"),
  updaterGetStatus: (): Promise<UpdaterStatusPayload> =>
    ipcRenderer.invoke("updater:get-status"),
  updaterCheck: () => ipcRenderer.invoke("updater:check"),
  updaterInstall: () => ipcRenderer.invoke("updater:install"),
  onUpdaterStatus: (callback: (status: UpdaterStatusPayload) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      status: UpdaterStatusPayload,
    ) => callback(status);
    ipcRenderer.on("updater:status", handler);
    return () => ipcRenderer.removeListener("updater:status", handler);
  },
  platform: process.platform,
  screen: {
    getAccess: (): Promise<ScreenAccessStatus> =>
      ipcRenderer.invoke("screen:get-access"),
    openSettings: (): Promise<boolean> =>
      ipcRenderer.invoke("screen:open-settings"),
    triggerPrompt: (): Promise<ScreenAccessStatus> =>
      ipcRenderer.invoke("screen:trigger-prompt"),
    capture: (options?: ScreenCaptureOptions): Promise<ScreenCaptureResult> =>
      options
        ? ipcRenderer.invoke("screen:capture", options)
        : ipcRenderer.invoke("screen:capture"),
    onCaptureAndAsk: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on("screen:capture-and-ask", handler);
      return () =>
        ipcRenderer.removeListener("screen:capture-and-ask", handler);
    },
    getDisplays: (): Promise<ScreenDisplaysState> =>
      ipcRenderer.invoke("screen:get-displays"),
    setCaptureDisplay: (
      preference: CaptureDisplayPreference,
    ): Promise<ScreenDisplaysState> =>
      ipcRenderer.invoke("screen:set-capture-display", preference),
    onDisplaysChanged: (callback: (state: ScreenDisplaysState) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: ScreenDisplaysState,
      ) => callback(state);
      ipcRenderer.on("screen:displays-changed", handler);
      return () =>
        ipcRenderer.removeListener("screen:displays-changed", handler);
    },
  },
  shortcuts: {
    getStatus: (): Promise<GlobalShortcutsStatus> =>
      ipcRenderer.invoke("shortcuts:get-status"),
    setEnabled: (enabled: boolean): Promise<GlobalShortcutsStatus> =>
      ipcRenderer.invoke("shortcuts:set-enabled", enabled),
    reregister: (): Promise<GlobalShortcutsStatus> =>
      ipcRenderer.invoke("shortcuts:reregister"),
    setShortcut: (
      action: GlobalShortcutAction,
      accelerator: string,
    ): Promise<GlobalShortcutUpdateResult> =>
      ipcRenderer.invoke("shortcuts:set", action, accelerator),
    resetShortcut: (
      action: GlobalShortcutAction,
    ): Promise<GlobalShortcutUpdateResult> =>
      ipcRenderer.invoke("shortcuts:reset", action),
    resetAll: (): Promise<GlobalShortcutsStatus> =>
      ipcRenderer.invoke("shortcuts:reset-all"),
    setRecording: (recording: boolean): Promise<void> =>
      ipcRenderer.invoke("shortcuts:set-recording", recording),
    onAction: (callback: (action: GlobalShortcutAction) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        action: GlobalShortcutAction,
      ) => callback(action);
      ipcRenderer.on("shortcuts:action", handler);
      return () => ipcRenderer.removeListener("shortcuts:action", handler);
    },
    onStatusChanged: (callback: (status: GlobalShortcutsStatus) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        status: GlobalShortcutsStatus,
      ) => callback(status);
      ipcRenderer.on("shortcuts:status-changed", handler);
      return () =>
        ipcRenderer.removeListener("shortcuts:status-changed", handler);
    },
  },
  byok: {
    getStatus: (): Promise<ByokStatus> => ipcRenderer.invoke("byok:get-status"),
    set: (
      partial: ByokSetPayload,
    ): Promise<
      { ok: true; status: ByokStatus } | { ok: false; error: string }
    > => ipcRenderer.invoke("byok:set", partial),
    clear: (): Promise<{ ok: true }> => ipcRenderer.invoke("byok:clear"),
    chatStream: (
      args: ByokChatStreamArgs,
    ): Promise<
      { ok: true } | { ok: false; error: string; aborted?: boolean }
    > => ipcRenderer.invoke("byok:chat-stream", args),
    chatAbort: (streamId: string): Promise<{ ok: true }> =>
      ipcRenderer.invoke("byok:chat-abort", streamId),
    onChatChunk: (callback: (chunk: ByokChatChunk) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        chunk: ByokChatChunk,
      ) => callback(chunk);
      ipcRenderer.on("byok:chat-chunk", handler);
      return () => ipcRenderer.removeListener("byok:chat-chunk", handler);
    },
    testLlm: (args: ByokTestLlmArgs): Promise<ByokTestLlmResult> =>
      ipcRenderer.invoke("byok:test-llm", args),
    testStt: (args: ByokTestSttArgs): Promise<ByokTestSttResult> =>
      ipcRenderer.invoke("byok:test-stt", args),
    transcribeAudio: (
      args: ByokTranscribeAudioArgs,
    ): Promise<{ text: string }> =>
      ipcRenderer.invoke("byok:transcribe-audio", args),
    wsOpen: (
      args: ByokWsOpenArgs,
    ): Promise<{ ok: true } | { ok: false; error: string }> =>
      ipcRenderer.invoke("byok:ws-open", args),
    wsSend: (args: ByokWsSendArgs): void =>
      ipcRenderer.send("byok:ws-send", args),
    wsClose: (
      wsId: string,
      code?: number,
      reason?: string,
    ): Promise<{ ok: true }> =>
      ipcRenderer.invoke("byok:ws-close", wsId, code, reason),
    onWsEvent: (callback: (ev: ByokWsEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, ev: ByokWsEvent) =>
        callback(ev);
      ipcRenderer.on("byok:ws-event", handler);
      return () => ipcRenderer.removeListener("byok:ws-event", handler);
    },
  },
});
