import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const { mock } = (await import("bun:test" as string)) as {
  mock: {
    module: (specifier: string, factory: () => Record<string, unknown>) => void;
  };
};

class MockAutoUpdater extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  checkForUpdatesCalls = 0;
  quitAndInstallCalls: Array<{ isSilent: boolean; isForceRunAfter: boolean }> =
    [];

  async checkForUpdates(): Promise<void> {
    this.checkForUpdatesCalls += 1;
  }

  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void {
    this.quitAndInstallCalls.push({ isSilent, isForceRunAfter });
  }
}

const mockAutoUpdater = new MockAutoUpdater();
const sentMessages: Array<{ channel: string; payload: unknown }> = [];
let showMessageBoxCalls = 0;
let windowFocusCalls = 0;

const mockWin = {
  isDestroyed: () => false,
  focus: () => {
    windowFocusCalls += 1;
  },
  webContents: {
    send: (channel: string, payload: unknown) => {
      sentMessages.push({ channel, payload });
    },
  },
};

function installMocks() {
  mock.module("electron", () => ({
    app: {
      isPackaged: true,
      getVersion: () => "0.31.0",
      getPath: () => "/tmp",
      relaunch: () => {},
      exit: () => {},
    },
    BrowserWindow: {
      getAllWindows: () => [mockWin],
    },
    desktopCapturer: {
      getSources: async () => [],
    },
    dialog: {
      showMessageBox: async () => {
        showMessageBoxCalls += 1;
        return { response: 0, checkboxChecked: false };
      },
    },
    ipcMain: {
      handle: () => {},
      on: () => {},
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
      isAsyncEncryptionAvailable: async () => false,
      encryptStringAsync: async (s: string) => Buffer.from(s, "utf8"),
      decryptStringAsync: async (b: Buffer) => ({
        result: b.toString("utf8"),
        shouldReEncrypt: false,
      }),
    },
    shell: {
      openExternal: async () => {},
    },
  }));

  mock.module("electron-updater", () => ({
    autoUpdater: mockAutoUpdater,
  }));
}

installMocks();

const updater = await import("./updater");

describe("electron/updater", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalSetInterval = globalThis.setInterval;

  beforeEach(() => {
    installMocks();
    sentMessages.length = 0;
    showMessageBoxCalls = 0;
    windowFocusCalls = 0;
    mockAutoUpdater.removeAllListeners();
    mockAutoUpdater.autoDownload = false;
    mockAutoUpdater.autoInstallOnAppQuit = false;
    mockAutoUpdater.checkForUpdatesCalls = 0;
    mockAutoUpdater.quitAndInstallCalls = [];
    // Stub timers so initAutoUpdater does not schedule real background timers in tests.
    globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;
    globalThis.setInterval = (() => 0) as unknown as typeof setInterval;
  });

  afterEach(() => {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.setInterval = originalSetInterval;
    mockAutoUpdater.removeAllListeners();
  });

  it("does not reference dialog.showMessageBox in electron/updater.ts", () => {
    const source = fs.readFileSync(
      path.resolve(import.meta.dir, "updater.ts"),
      "utf8",
    );
    assert.equal(source.includes("showMessageBox"), false);
  });

  const getMockWindows = () => [mockWin as never];

  it("broadcasts downloaded status without opening a native dialog or stealing focus", () => {
    updater.initAutoUpdater({ getWindows: getMockWindows });

    const expectedAuto = process.platform !== "darwin";
    assert.equal(mockAutoUpdater.autoDownload, expectedAuto);
    assert.equal(mockAutoUpdater.autoInstallOnAppQuit, expectedAuto);

    mockAutoUpdater.emit("update-downloaded", { version: "0.32.0" });

    assert.equal(showMessageBoxCalls, 0);
    assert.equal(windowFocusCalls, 0);
    assert.equal(mockAutoUpdater.quitAndInstallCalls.length, 0);
    assert.equal(updater.isInstallingUpdate(), false);
    assert.deepEqual(updater.getUpdaterStatus(), {
      type: "downloaded",
      version: "0.32.0",
    });
    assert.deepEqual(sentMessages, [
      {
        channel: "updater:status",
        payload: { type: "downloaded", version: "0.32.0" },
      },
    ]);
  });

  it("installs downloaded update when installDownloadedUpdate is called explicitly", () => {
    updater.initAutoUpdater({ getWindows: getMockWindows });
    mockAutoUpdater.emit("update-downloaded", { version: "0.32.0" });

    updater.installDownloadedUpdate();

    if (process.platform === "darwin") {
      assert.equal(mockAutoUpdater.quitAndInstallCalls.length, 0);
      assert.equal(updater.isInstallingUpdate(), false);
    } else {
      assert.equal(updater.isInstallingUpdate(), true);
      assert.deepEqual(mockAutoUpdater.quitAndInstallCalls, [
        { isSilent: false, isForceRunAfter: true },
      ]);
    }
  });
});
