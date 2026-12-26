import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ByokStatus, ElectronAPI } from "@/electron";
import { GITHUB_REPO_URL } from "./constant";
import {
  buildGitHubIssueUrl,
  collectDiagnostics,
  formatDiagnosticsReport,
} from "./diagnostics";

describe("diagnostics collection and formatting", () => {
  it("strips API keys and bearer tokens from formatted diagnostics reports", async () => {
    const leakyError = new Error(
      "Request failed with Authorization: Bearer super-secret-jwt-token and sk-proj-1234567890abcdef and gsk_abcdef1234567890 and AIzaSyA1234567890123456789012345",
    );

    const snapshot = await collectDiagnostics({
      electronAPI: null,
      byokStatus: null,
      error: leakyError,
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    });

    const report = formatDiagnosticsReport(snapshot);
    assert.ok(!report.includes("super-secret-jwt-token"));
    assert.ok(!report.includes("sk-proj-1234567890abcdef"));
    assert.ok(!report.includes("gsk_abcdef1234567890"));
    assert.ok(!report.includes("AIzaSyA1234567890123456789012345"));
    assert.ok(report.includes("[redacted-bearer]"));
    assert.ok(report.includes("[redacted-key]"));
  });

  it("falls back safely when window.electronAPI is absent", async () => {
    const snapshot = await collectDiagnostics({
      electronAPI: null,
      byokStatus: null,
      error: new Error("Early render crash"),
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    });

    assert.equal(snapshot.runtime, "web");
    assert.equal(snapshot.appVersion, "Web");
    assert.equal(snapshot.platform, "Windows (browser)");
    assert.equal(snapshot.screenAccess, "N/A (Browser)");
    assert.equal(snapshot.globalShortcuts, "N/A (Browser)");
    assert.equal(snapshot.aiConfigured, false);
    assert.equal(snapshot.sttConfigured, false);
    assert.equal(snapshot.errorMessage, "Error: Early render crash");
  });

  it("falls back safely when individual Electron IPC calls reject", async () => {
    const failingApi: Partial<ElectronAPI> = {
      platform: "darwin",
      updaterGetVersion: () => Promise.reject(new Error("updater offline")),
      screen: {
        getAccess: () => Promise.reject(new Error("tcc failed")),
        openSettings: () => Promise.resolve(false),
        triggerPrompt: () => Promise.resolve("unknown"),
        capture: () => Promise.resolve({ success: false, error: "denied" }),
        onCaptureAndAsk: () => () => {},
      },
      shortcuts: {
        getStatus: () => Promise.reject(new Error("shortcuts ipc failed")),
        setEnabled: () => Promise.resolve({ enabled: false, shortcuts: [] }),
        reregister: () => Promise.resolve({ enabled: false, shortcuts: [] }),
        onAction: () => () => {},
        onStatusChanged: () => () => {},
      },
      byok: {
        getStatus: () => Promise.reject(new Error("keystore locked")),
      } as unknown as ElectronAPI["byok"],
    };

    const snapshot = await collectDiagnostics({
      electronAPI: failingApi,
    });

    assert.equal(snapshot.runtime, "electron");
    assert.equal(snapshot.appVersion, "Unknown");
    assert.equal(snapshot.platform, "macOS (darwin)");
    assert.equal(snapshot.screenAccess, "Unavailable");
    assert.equal(snapshot.globalShortcuts, "Unavailable");
    assert.equal(snapshot.aiConfigured, false);
  });

  it("collects redacted Electron metadata without exposing tokens", async () => {
    const byokStatus: ByokStatus = {
      sttProvider: "deepgram",
      deepgram: {
        tokenMasked: "••••9876",
        tokenLast4: "9876",
        baseUrl: "https://api.deepgram.com",
        host: "api.deepgram.com",
        model: "nova-3",
      },
      openai: {
        tokenMasked: "••••4321",
        tokenLast4: "4321",
        baseUrl: "https://api.openai.com/v1",
        host: "api.openai.com",
        modelName: "gpt-6-luna",
      },
      llmProviders: [
        {
          id: "default",
          name: "OpenAI",
          tokenMasked: "••••4321",
          tokenLast4: "4321",
          baseUrl: "https://api.openai.com/v1",
          host: "api.openai.com",
          modelName: "gpt-6-luna",
        },
      ],
      activeLlmProviderId: "default",
      openaiStt: null,
      encryptionAvailable: true,
    };

    const mockApi: Partial<ElectronAPI> = {
      platform: "darwin",
      updaterGetVersion: () => Promise.resolve("0.29.0"),
      screen: {
        getAccess: () => Promise.resolve("granted"),
        openSettings: () => Promise.resolve(true),
        triggerPrompt: () => Promise.resolve("granted"),
        capture: () => Promise.resolve({ success: true, dataUrl: "" }),
        onCaptureAndAsk: () => () => {},
      },
      shortcuts: {
        getStatus: () =>
          Promise.resolve({
            enabled: true,
            shortcuts: [
              {
                action: "generate-answer",
                accelerator: "CommandOrControl+Shift+G",
                defaultAccelerator: "CommandOrControl+Shift+G",
                isCustom: false,
                label: "Answer",
                description: "Generate answer",
                registered: true,
              },
              {
                action: "toggle-stealth",
                accelerator: "CommandOrControl+Shift+E",
                defaultAccelerator: "CommandOrControl+Shift+E",
                isCustom: false,
                label: "Stealth",
                description: "Toggle stealth",
                registered: true,
              },
            ],
          }),
        setEnabled: () => Promise.resolve({ enabled: true, shortcuts: [] }),
        reregister: () => Promise.resolve({ enabled: true, shortcuts: [] }),
        onAction: () => () => {},
        onStatusChanged: () => () => {},
      },
      byok: {
        getStatus: () => Promise.resolve(byokStatus),
      } as unknown as ElectronAPI["byok"],
    };

    const snapshot = await collectDiagnostics({ electronAPI: mockApi });
    const report = formatDiagnosticsReport(snapshot);

    assert.ok(report.includes("App Version: v0.29.0"));
    assert.ok(report.includes("Platform: macOS (darwin)"));
    assert.ok(report.includes("AI Provider: OpenAI (Configured)"));
    assert.ok(report.includes("Speech-to-Text: Deepgram (Configured)"));
    assert.ok(report.includes("Screen Access: Granted"));
    assert.ok(report.includes("Global Shortcuts: Active (2/2)"));
    assert.ok(!report.includes("4321"));
    assert.ok(!report.includes("9876"));
  });

  it("bounds pre-filled GitHub Issue URL length and scrubs secrets", () => {
    const hugeError = `HTTP 401 Bearer secret-token-abc sk-live-9876543210abcdef ${"x".repeat(5000)}`;
    const url = buildGitHubIssueUrl({
      title: "Setup failure with sk-live-9876543210abcdef",
      summary: "Hit 401 when testing key",
      error: hugeError,
      diagnostics: "App Version: v0.29.0\n" + "Detail line\n".repeat(400),
      maxUrlLength: 1800,
    });

    assert.ok(url.startsWith(`${GITHUB_REPO_URL}/issues/new?`));
    assert.ok(
      url.length <= 1800,
      `Expected URL length <= 1800, got ${url.length}`,
    );
    assert.ok(!url.includes("secret-token-abc"));
    assert.ok(!url.includes("sk-live-9876543210abcdef"));
    assert.ok(url.includes("truncated"));
  });
});
