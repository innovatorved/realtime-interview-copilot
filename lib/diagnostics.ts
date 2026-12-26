import type { ByokStatus, ElectronAPI } from "@/electron";
import { scrubSecrets } from "@/lib/api-errors";
import { getByokStatus } from "@/lib/byok-local";
import { inferProviderName } from "@/lib/byok-shared";
import { GITHUB_REPO_URL } from "@/lib/constant";

export interface DiagnosticsSnapshot {
  appVersion: string;
  platform: string;
  runtime: "electron" | "web";
  aiProvider: string;
  aiModel?: string;
  aiHost?: string;
  aiConfigured: boolean;
  sttProvider: string;
  sttModel?: string;
  sttHost?: string;
  sttConfigured: boolean;
  screenAccess: string;
  globalShortcuts: string;
  errorMessage?: string;
  collectedAt: string;
}

export interface CollectDiagnosticsOptions {
  error?: unknown;
  byokStatus?: ByokStatus | null;
  electronAPI?: Partial<ElectronAPI> | null;
  userAgent?: string;
}

export interface BuildGitHubIssueUrlOptions {
  title?: string;
  summary?: string;
  diagnostics?: DiagnosticsSnapshot | string | null;
  error?: unknown;
  maxUrlLength?: number;
}

const DEFAULT_MAX_ISSUE_URL_LENGTH = 2000;
const MAX_ERROR_MESSAGE_LENGTH = 500;
const MAX_ISSUE_TITLE_LENGTH = 120;

function formatPlatform(rawPlatform?: string, userAgent?: string): string {
  if (rawPlatform === "darwin") return "macOS (darwin)";
  if (rawPlatform === "win32") return "Windows (win32)";
  if (rawPlatform === "linux") return "Linux (linux)";
  if (rawPlatform && rawPlatform.trim()) return rawPlatform.trim();

  const ua =
    userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (/Mac OS X|Macintosh/i.test(ua)) return "macOS (browser)";
  if (/Windows/i.test(ua)) return "Windows (browser)";
  if (/Linux/i.test(ua)) return "Linux (browser)";
  return "Browser (web)";
}

function formatAppVersion(
  rawVersion: string | null | undefined,
  runtime: "electron" | "web",
): string {
  const trimmed = rawVersion?.trim();
  if (!trimmed) {
    return runtime === "electron" ? "Unknown" : "Web";
  }
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

function formatScreenAccess(raw?: string | null): string {
  switch (raw) {
    case "granted":
      return "Granted";
    case "denied":
      return "Denied";
    case "restricted":
      return "Restricted";
    case "not-determined":
      return "Not determined";
    case "unknown":
      return "Unknown";
    default:
      return "Unavailable";
  }
}

export function extractSafeErrorText(error: unknown): string {
  if (error === null || error === undefined) return "";
  let raw = "";
  if (error instanceof Error) {
    const msg = error.message?.trim() || "";
    const name = error.name?.trim() || "";
    raw =
      name && msg && !msg.startsWith(name) ? `${name}: ${msg}` : msg || name;
  } else if (typeof error === "string") {
    raw = error;
  } else {
    try {
      raw = String(error);
    } catch {
      raw = "Unknown error";
    }
  }
  const scrubbed = scrubSecrets(raw).replace(/\s+/g, " ").trim();
  if (!scrubbed) return "";
  return scrubbed.length <= MAX_ERROR_MESSAGE_LENGTH
    ? scrubbed
    : `${scrubbed.slice(0, MAX_ERROR_MESSAGE_LENGTH - 1)}…`;
}

function extractByokMetadata(status: ByokStatus | null | undefined): {
  aiProvider: string;
  aiModel?: string;
  aiHost?: string;
  aiConfigured: boolean;
  sttProvider: string;
  sttModel?: string;
  sttHost?: string;
  sttConfigured: boolean;
} {
  if (!status) {
    return {
      aiProvider: "Not configured",
      aiConfigured: false,
      sttProvider: "Not configured",
      sttConfigured: false,
    };
  }

  let aiProvider = "Not configured";
  let aiModel: string | undefined;
  let aiHost: string | undefined;
  let aiConfigured = false;

  if (status.openai) {
    const activeSaved = status.activeLlmProviderId
      ? status.llmProviders?.find((p) => p.id === status.activeLlmProviderId)
      : undefined;
    aiProvider =
      activeSaved?.name?.trim() || inferProviderName(status.openai.baseUrl);
    aiModel = status.openai.modelName || undefined;
    aiHost = status.openai.host || undefined;
    aiConfigured = true;
  }

  let sttProvider = "OpenAI";
  let sttModel: string | undefined;
  let sttHost: string | undefined;
  let sttConfigured = false;

  if (status.sttProvider === "deepgram") {
    sttProvider = "Deepgram";
    sttConfigured = Boolean(status.deepgram);
    sttModel = status.deepgram?.model || (sttConfigured ? "nova-3" : undefined);
    sttHost = status.deepgram?.host || undefined;
  } else {
    sttProvider = "OpenAI";
    sttConfigured = Boolean(status.openaiStt?.effectiveKeyConfigured);
    sttModel = status.openaiStt?.model || undefined;
    sttHost = status.openaiStt?.host || undefined;
  }

  return {
    aiProvider,
    aiModel,
    aiHost,
    aiConfigured,
    sttProvider,
    sttModel,
    sttHost,
    sttConfigured,
  };
}

export async function collectDiagnostics(
  options: CollectDiagnosticsOptions = {},
): Promise<DiagnosticsSnapshot> {
  const api =
    options.electronAPI !== undefined
      ? options.electronAPI
      : typeof window !== "undefined"
        ? window.electronAPI
        : undefined;
  const runtime: "electron" | "web" = api ? "electron" : "web";

  const [versionRes, screenRes, shortcutsRes, byokRes] =
    await Promise.allSettled([
      api?.updaterGetVersion ? api.updaterGetVersion() : Promise.resolve(null),
      api?.screen?.getAccess ? api.screen.getAccess() : Promise.resolve(null),
      api?.shortcuts?.getStatus
        ? api.shortcuts.getStatus()
        : Promise.resolve(null),
      options.byokStatus !== undefined
        ? Promise.resolve(options.byokStatus)
        : api?.byok?.getStatus
          ? api.byok.getStatus()
          : getByokStatus(),
    ]);

  const rawVersion =
    versionRes.status === "fulfilled" ? versionRes.value : null;
  const appVersion = formatAppVersion(rawVersion, runtime);
  const platform = formatPlatform(api?.platform, options.userAgent);

  let screenAccess: string;
  if (!api) {
    screenAccess = "N/A (Browser)";
  } else if (screenRes.status === "fulfilled" && screenRes.value) {
    screenAccess = formatScreenAccess(screenRes.value);
  } else {
    screenAccess = "Unavailable";
  }

  let globalShortcuts: string;
  if (!api) {
    globalShortcuts = "N/A (Browser)";
  } else if (shortcutsRes.status === "fulfilled" && shortcutsRes.value) {
    const s = shortcutsRes.value;
    if (!s.enabled) {
      globalShortcuts = "Disabled";
    } else {
      const total = Array.isArray(s.shortcuts) ? s.shortcuts.length : 0;
      const registered = Array.isArray(s.shortcuts)
        ? s.shortcuts.filter((entry) => entry.registered).length
        : 0;
      if (total > 0 && registered === total) {
        globalShortcuts = `Active (${registered}/${total})`;
      } else if (total > 0) {
        globalShortcuts = `Partial (${registered}/${total})`;
      } else {
        globalShortcuts = "Active";
      }
    }
  } else {
    globalShortcuts = "Unavailable";
  }

  const resolvedByok = byokRes.status === "fulfilled" ? byokRes.value : null;
  const byokMeta = extractByokMetadata(resolvedByok);
  const errorMessage = extractSafeErrorText(options.error) || undefined;

  return {
    appVersion,
    platform,
    runtime,
    ...byokMeta,
    screenAccess,
    globalShortcuts,
    errorMessage,
    collectedAt: new Date().toISOString(),
  };
}

export function formatDiagnosticsReport(snapshot: DiagnosticsSnapshot): string {
  const aiDetails = snapshot.aiConfigured
    ? [
        `${snapshot.aiProvider} (Configured)`,
        snapshot.aiModel ? `model: ${snapshot.aiModel}` : "",
        snapshot.aiHost ? `host: ${snapshot.aiHost}` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "Not configured";

  const sttDetails = snapshot.sttConfigured
    ? [
        `${snapshot.sttProvider} (Configured)`,
        snapshot.sttModel ? `model: ${snapshot.sttModel}` : "",
        snapshot.sttHost ? `host: ${snapshot.sttHost}` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : `${snapshot.sttProvider} (Not configured)`;

  const lines = [
    `App Version: ${snapshot.appVersion}`,
    `Platform: ${snapshot.platform}`,
    `AI Provider: ${aiDetails}`,
    `Speech-to-Text: ${sttDetails}`,
    `Screen Access: ${snapshot.screenAccess}`,
    `Global Shortcuts: ${snapshot.globalShortcuts}`,
  ];

  if (snapshot.errorMessage) {
    lines.push(`Error: ${snapshot.errorMessage}`);
  }

  return scrubSecrets(lines.join("\n"));
}

export function buildGitHubIssueUrl(
  options: BuildGitHubIssueUrlOptions = {},
): string {
  const baseUrl = `${GITHUB_REPO_URL}/issues/new`;
  const maxUrlLength = Math.max(
    256,
    options.maxUrlLength ?? DEFAULT_MAX_ISSUE_URL_LENGTH,
  );

  const rawTitle = scrubSecrets(options.title || "").trim();
  const title =
    rawTitle.length <= MAX_ISSUE_TITLE_LENGTH
      ? rawTitle
      : `${rawTitle.slice(0, MAX_ISSUE_TITLE_LENGTH - 1)}…`;

  const sections: string[] = [];
  const safeSummary = scrubSecrets(options.summary || "").trim();
  sections.push(
    `### What happened\n${safeSummary || "Describe what you were doing and what you expected to happen."}`,
  );

  const safeError = extractSafeErrorText(options.error);
  if (safeError) {
    sections.push(`### Error\n\`\`\`\n${safeError}\n\`\`\``);
  }

  const diagnosticsText =
    typeof options.diagnostics === "string"
      ? scrubSecrets(options.diagnostics).trim()
      : options.diagnostics
        ? formatDiagnosticsReport(options.diagnostics)
        : "";

  if (diagnosticsText) {
    sections.push(`### Diagnostics\n\`\`\`\n${diagnosticsText}\n\`\`\``);
  }

  const fullBody = scrubSecrets(sections.join("\n\n"));

  const buildUrl = (bodyText: string): string => {
    const params = new URLSearchParams();
    if (title) params.set("title", title);
    if (bodyText) params.set("body", bodyText);
    const qs = params.toString();
    return qs ? `${baseUrl}?${qs}` : baseUrl;
  };

  const initialUrl = buildUrl(fullBody);
  if (initialUrl.length <= maxUrlLength) {
    return initialUrl;
  }

  const suffix = "\n…(truncated)";
  let low = 0;
  let high = fullBody.length;
  let bestUrl = buildUrl("");

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidateBody =
      mid > 0 ? `${fullBody.slice(0, mid).trimEnd()}${suffix}` : "";
    const candidateUrl = buildUrl(candidateBody);
    if (candidateUrl.length <= maxUrlLength) {
      bestUrl = candidateUrl;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return bestUrl;
}
