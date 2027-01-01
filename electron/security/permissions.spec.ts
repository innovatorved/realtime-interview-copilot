import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import * as path from "path";
import { pathToFileURL } from "url";
import type { Session } from "electron";

const APP_PATH = path.resolve("/opt/realtime-interview-copilot");
const PACKAGED_OUT_URL = pathToFileURL(
  path.join(APP_PATH, "out", "index.html"),
).href;
const OUTSIDE_FILE_URL = pathToFileURL(
  path.join(APP_PATH, "other", "index.html"),
).href;

const mockApp = {
  isPackaged: true,
  getAppPath: () => APP_PATH,
};

const mockSources = [{ id: "screen:0:0", name: "Primary Display" }];
const mockGetSources = mock(async () => mockSources);

mock.module("electron", () => ({
  app: mockApp,
  desktopCapturer: {
    getSources: mockGetSources,
  },
  ipcMain: {
    handle: () => {},
    on: () => {},
  },
  safeStorage: {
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

const { installDisplayMediaHandler, installPermissionRequestHandler } =
  await import("./permissions");

type PermissionRequestHandler = (
  wc: { getURL: () => string },
  permission: string,
  callback: (granted: boolean) => void,
  details?: { requestingUrl?: string },
) => void;

type PermissionCheckHandler = (
  wc: { getURL: () => string } | null,
  permission: string,
  requestingOrigin?: string,
  details?: { requestingUrl?: string; isMainFrame?: boolean },
) => boolean;

type DisplayMediaHandler = (
  request: {
    frame: { url: string } | null;
    securityOrigin: string;
  },
  callback: (streams: Record<string, unknown>) => void,
) => Promise<void> | void;

function createFakeSession() {
  let requestHandler: PermissionRequestHandler | null = null;
  let checkHandler: PermissionCheckHandler | null = null;
  let displayMediaHandler: DisplayMediaHandler | null = null;
  let displayMediaOpts: unknown;

  const fakeSession = {
    setPermissionRequestHandler(handler: PermissionRequestHandler) {
      requestHandler = handler;
    },
    setPermissionCheckHandler(handler: PermissionCheckHandler) {
      checkHandler = handler;
    },
    setDisplayMediaRequestHandler(
      handler: DisplayMediaHandler,
      opts?: unknown,
    ) {
      displayMediaHandler = handler;
      displayMediaOpts = opts;
    },
  } as unknown as Session;

  return {
    fakeSession,
    getRequestHandler: () => {
      if (!requestHandler) throw new Error("requestHandler not installed");
      return requestHandler;
    },
    getCheckHandler: () => {
      if (!checkHandler) throw new Error("checkHandler not installed");
      return checkHandler;
    },
    getDisplayMediaHandler: () => {
      if (!displayMediaHandler) {
        throw new Error("displayMediaHandler not installed");
      }
      return displayMediaHandler;
    },
    getDisplayMediaOpts: () => displayMediaOpts,
  };
}

describe("electron/security/permissions", () => {
  const originalDevPort = process.env.DEV_PORT;

  beforeEach(() => {
    mockApp.isPackaged = true;
    delete process.env.DEV_PORT;
    mockGetSources.mockClear();
    mockGetSources.mockImplementation(async () => mockSources);
  });

  afterEach(() => {
    if (originalDevPort === undefined) {
      delete process.env.DEV_PORT;
    } else {
      process.env.DEV_PORT = originalDevPort;
    }
  });

  describe("installPermissionRequestHandler", () => {
    it("allows media and display-capture for packaged file:// URLs even with opaque null requestingOrigin", () => {
      const { fakeSession, getCheckHandler, getRequestHandler } =
        createFakeSession();
      installPermissionRequestHandler(fakeSession);

      const check = getCheckHandler();
      const request = getRequestHandler();

      expect(
        check({ getURL: () => PACKAGED_OUT_URL }, "media", "null", {
          requestingUrl: PACKAGED_OUT_URL,
          isMainFrame: true,
        }),
      ).toBe(true);
      expect(
        check({ getURL: () => PACKAGED_OUT_URL }, "display-capture", "null", {
          isMainFrame: true,
        }),
      ).toBe(true);
      expect(
        check({ getURL: () => "" }, "media", "null", {
          requestingUrl: PACKAGED_OUT_URL,
          isMainFrame: true,
        }),
      ).toBe(true);

      const decisions: boolean[] = [];
      request(
        { getURL: () => PACKAGED_OUT_URL },
        "media",
        (granted) => decisions.push(granted),
        { requestingUrl: PACKAGED_OUT_URL },
      );
      request(
        { getURL: () => PACKAGED_OUT_URL },
        "display-capture",
        (granted) => decisions.push(granted),
        { requestingUrl: PACKAGED_OUT_URL },
      );
      expect(decisions).toEqual([true, true]);
    });

    it("allows dev localhost URLs only when unpackaged with DEV_PORT", () => {
      const { fakeSession, getCheckHandler } = createFakeSession();
      installPermissionRequestHandler(fakeSession);
      const check = getCheckHandler();

      expect(
        check(
          { getURL: () => "http://localhost:3000/" },
          "media",
          "http://localhost:3000",
          { requestingUrl: "http://localhost:3000/", isMainFrame: true },
        ),
      ).toBe(false);

      mockApp.isPackaged = false;
      process.env.DEV_PORT = "3000";

      expect(
        check(
          { getURL: () => "http://localhost:3000/" },
          "media",
          "http://localhost:3000",
          { requestingUrl: "http://localhost:3000/", isMainFrame: true },
        ),
      ).toBe(true);
    });

    it("fails closed on empty URLs and null webContents in setPermissionCheckHandler", () => {
      const { fakeSession, getCheckHandler } = createFakeSession();
      installPermissionRequestHandler(fakeSession);
      const check = getCheckHandler();

      expect(check({ getURL: () => "" }, "display-capture")).toBe(false);
      expect(check({ getURL: () => "" }, "media")).toBe(false);
      expect(check(null, "media")).toBe(false);
      expect(check(null, "display-capture")).toBe(false);
      expect(
        check(null, "media", "", { requestingUrl: "", isMainFrame: false }),
      ).toBe(false);
    });

    it("denies untrusted origins, non-out file URLs, opaque URLs, and non-media permissions", () => {
      const { fakeSession, getCheckHandler, getRequestHandler } =
        createFakeSession();
      installPermissionRequestHandler(fakeSession);
      const check = getCheckHandler();
      const request = getRequestHandler();

      for (const untrusted of [
        "https://evil.example/page",
        "about:blank",
        "blob:null/1234",
        OUTSIDE_FILE_URL,
      ]) {
        expect(
          check({ getURL: () => untrusted }, "media", untrusted, {
            requestingUrl: untrusted,
            isMainFrame: true,
          }),
        ).toBe(false);

        let decision = true;
        request(
          { getURL: () => untrusted },
          "media",
          (granted) => {
            decision = granted;
          },
          { requestingUrl: untrusted },
        );
        expect(decision).toBe(false);
      }

      // Untrusted subframe inside a trusted main window must be denied.
      expect(
        check(
          { getURL: () => PACKAGED_OUT_URL },
          "media",
          "https://evil.example",
          {
            requestingUrl: "https://evil.example/embed",
            isMainFrame: false,
          },
        ),
      ).toBe(false);

      // Non-media permissions must be denied even for trusted origins.
      expect(
        check({ getURL: () => PACKAGED_OUT_URL }, "notifications", "null", {
          requestingUrl: PACKAGED_OUT_URL,
          isMainFrame: true,
        }),
      ).toBe(false);
    });
  });

  describe("installDisplayMediaHandler", () => {
    it("grants primary screen video and loopback audio for trusted packaged file:// frames", async () => {
      const { fakeSession, getDisplayMediaHandler, getDisplayMediaOpts } =
        createFakeSession();
      installDisplayMediaHandler(fakeSession);
      const handler = getDisplayMediaHandler();

      expect(getDisplayMediaOpts()).toEqual({ useSystemPicker: false });

      let result: Record<string, unknown> | undefined;
      await handler(
        { frame: { url: PACKAGED_OUT_URL }, securityOrigin: "null" },
        (streams) => {
          result = streams;
        },
      );

      expect(mockGetSources).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ video: mockSources[0], audio: "loopback" });
    });

    it("fails closed on empty frame URL, null frame, and untrusted origins without calling desktopCapturer", async () => {
      const { fakeSession, getDisplayMediaHandler } = createFakeSession();
      installDisplayMediaHandler(fakeSession);
      const handler = getDisplayMediaHandler();

      mockApp.isPackaged = false;
      process.env.DEV_PORT = "3000";

      const cases: Array<{
        frame: { url: string } | null;
        securityOrigin: string;
      }> = [
        { frame: { url: "" }, securityOrigin: "" },
        { frame: null, securityOrigin: "" },
        { frame: null, securityOrigin: "http://localhost:3000" },
        { frame: { url: "" }, securityOrigin: "http://localhost:3000" },
        {
          frame: { url: "https://evil.example/" },
          securityOrigin: "https://evil.example",
        },
        { frame: { url: "about:blank" }, securityOrigin: "null" },
        { frame: { url: "blob:null/abc" }, securityOrigin: "null" },
        { frame: { url: OUTSIDE_FILE_URL }, securityOrigin: "null" },
      ];

      for (const req of cases) {
        let result: Record<string, unknown> | undefined;
        await handler(req, (streams) => {
          result = streams;
        });
        expect(result).toEqual({});
      }

      expect(mockGetSources).toHaveBeenCalledTimes(0);
    });

    it("returns empty streams when no screen sources are available", async () => {
      mockGetSources.mockImplementationOnce(async () => []);
      const { fakeSession, getDisplayMediaHandler } = createFakeSession();
      installDisplayMediaHandler(fakeSession);
      const handler = getDisplayMediaHandler();

      let result: Record<string, unknown> | undefined;
      await handler(
        { frame: { url: PACKAGED_OUT_URL }, securityOrigin: "null" },
        (streams) => {
          result = streams;
        },
      );

      expect(mockGetSources).toHaveBeenCalledTimes(1);
      expect(result).toEqual({});
    });
  });
});
