import type { ByokStatus } from "@/electron";

export type PreflightPlatform = "darwin" | "win32" | "linux" | "web";

export type ConnectionCheckStatus = "idle" | "testing" | "passed" | "failed";

export type PreflightSelfTestStatus =
  | "idle"
  | "running"
  | "passed"
  | "warning"
  | "error";

export interface PreflightChecksReadinessInput {
  llmConfigured: boolean;
  llmCheckState: ConnectionCheckStatus;
  sttConfigured: boolean;
  sttCheckState: ConnectionCheckStatus;
  osAudioReady: boolean;
  selfTestStatus: PreflightSelfTestStatus;
}

export function areAllPreflightChecksPassed(
  input: PreflightChecksReadinessInput,
): boolean {
  return (
    input.llmConfigured &&
    input.llmCheckState === "passed" &&
    input.sttConfigured &&
    input.sttCheckState === "passed" &&
    input.osAudioReady &&
    input.selfTestStatus === "passed"
  );
}

export interface PreflightVerificationRecord {
  verifiedAt: number;
  platform: PreflightPlatform;
  configFingerprint: string;
}

export interface OsAudioGuidance {
  platform: PreflightPlatform;
  platformLabel: string;
  captureMethodLabel: string;
  title: string;
  readySummary: string;
  actionSummary: string;
  steps: Array<{ title: string; body: string }>;
  silentRecoveryTips: string[];
  settingsButtonLabel: string | null;
}

const PREFLIGHT_STORAGE_KEY = "preflight.verified.v1";
const PREFLIGHT_DISMISSED_KEY = "preflight.dismissed.v1";
export const PREFLIGHT_OPEN_EVENT = "preflight:open";
export const PREFLIGHT_SPEECH_THRESHOLD = 0.045;
export const PREFLIGHT_SILENCE_WARNING_MS = 3_000;
export const PREFLIGHT_SELF_TEST_DURATION_MS = 5_000;

export function detectPreflightPlatform(): PreflightPlatform {
  if (typeof window === "undefined") return "web";
  const electronPlatform = window.electronAPI?.platform;
  if (electronPlatform === "darwin") return "darwin";
  if (electronPlatform === "win32") return "win32";
  if (electronPlatform === "linux") return "linux";
  if (electronPlatform) return "linux";
  return "web";
}

export function getOsAudioGuidance(
  platform: PreflightPlatform,
  isElectron: boolean,
): OsAudioGuidance {
  if (!isElectron || platform === "web") {
    return {
      platform: "web",
      platformLabel: "Browser",
      captureMethodLabel: "Tab / Window Audio",
      title: "OS Audio Setup (Browser)",
      readySummary:
        'Select your meeting tab or window and enable "Share audio"',
      actionSummary:
        "Browser dev mode captures audio from the shared tab or window",
      steps: [
        {
          title: "Pick the meeting tab or window",
          body: "When the browser share dialog opens, select the tab playing interview audio.",
        },
        {
          title: 'Enable "Share tab audio"',
          body: "Check the audio toggle at the bottom of the picker before clicking Share.",
        },
      ],
      silentRecoveryTips: [
        "Play audio in your browser or meeting app",
        'Confirm "Share audio" was enabled in the browser capture prompt',
      ],
      settingsButtonLabel: null,
    };
  }

  if (platform === "darwin") {
    return {
      platform: "darwin",
      platformLabel: "macOS",
      captureMethodLabel: "CoreAudio System Capture",
      title: "OS Audio Setup (macOS)",
      readySummary: "Screen Recording permission granted · System audio ready",
      actionSummary:
        "Grant Screen Recording permission in System Settings to capture system audio",
      steps: [
        {
          title: "Open macOS System Settings",
          body: "Go to Privacy & Security → Screen & System Audio Recording.",
        },
        {
          title: "Enable Meeting Copilot",
          body: "Toggle access on and relaunch the app if macOS prompts you.",
        },
      ],
      silentRecoveryTips: [
        "Play audio in your browser or meeting app",
        "Confirm Screen Recording is enabled for this app and relaunch if just granted",
        "Check that macOS system output is not muted",
      ],
      settingsButtonLabel: "Open System Settings",
    };
  }

  if (platform === "win32") {
    return {
      platform: "win32",
      platformLabel: "Windows",
      captureMethodLabel: "WASAPI Loopback",
      title: "OS Audio Setup (Windows)",
      readySummary: "WASAPI loopback ready · Sound permissions enabled",
      actionSummary:
        "Verify Windows WASAPI playback device and Sound permissions",
      steps: [
        {
          title: "Check default playback device",
          body: "Confirm your speakers or headphones are set as the default Windows output and not muted.",
        },
        {
          title: "Verify Windows Sound permissions",
          body: "Open Windows Sound Settings if audio capture fails or stays flat.",
        },
      ],
      silentRecoveryTips: [
        "Play audio in your browser or meeting app",
        "Confirm your default playback device is not muted in Windows Sound Settings",
        "Disable exclusive mode on your playback device if WASAPI loopback stays silent",
      ],
      settingsButtonLabel: "Open Sound Settings",
    };
  }

  return {
    platform: "linux",
    platformLabel: "Linux",
    captureMethodLabel: "PipeWire / PulseAudio",
    title: "OS Audio Setup (Linux)",
    readySummary: "PipeWire / PulseAudio monitor capture ready",
    actionSummary:
      "Confirm a PipeWire or PulseAudio monitor source is active and unmuted",
    steps: [
      {
        title: "Verify PipeWire or PulseAudio monitor sink",
        body: "Open Sound Settings or Pavucontrol and confirm your output sink monitor is unmuted.",
      },
      {
        title: "Keep audio playing on the default sink",
        body: "Route your browser or meeting app to the active default output device.",
      },
    ],
    silentRecoveryTips: [
      "Play audio in your browser or meeting app",
      "Confirm the PipeWire / PulseAudio monitor source is not muted in Pavucontrol",
      "Check that your meeting app outputs to the default audio sink",
    ],
    settingsButtonLabel: null,
  };
}

/** Deterministic non-secret fingerprint of active BYOK credentials/config. */
export function computeByokFingerprint(status: ByokStatus | null): string {
  if (!status) return "none";
  const llmPart = status.openai
    ? `llm:${status.openai.host}|${status.openai.modelName}|${status.openai.tokenLast4}`
    : "llm:none";
  const sttPart =
    status.sttProvider === "deepgram"
      ? status.deepgram
        ? `stt:dg:${status.deepgram.host}|${status.deepgram.model || ""}|${status.deepgram.tokenLast4}`
        : "stt:dg:none"
      : status.openaiStt
        ? `stt:oai:${status.openaiStt.useLlmKey ? "llm" : "sep"}|${status.openaiStt.host}|${status.openaiStt.model}|${status.openaiStt.tokenLast4 || ""}|${status.openaiStt.effectiveKeyConfigured ? "1" : "0"}`
        : "stt:oai:default";
  return `${llmPart}::${sttPart}`;
}

function loadPreflightVerification(
  storage?: Pick<Storage, "getItem">,
): PreflightVerificationRecord | null {
  const store =
    storage ??
    (typeof window !== "undefined" && typeof localStorage !== "undefined"
      ? localStorage
      : null);
  if (!store) return null;
  try {
    const raw = store.getItem(PREFLIGHT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PreflightVerificationRecord>;
    if (
      typeof parsed.verifiedAt === "number" &&
      Number.isFinite(parsed.verifiedAt) &&
      typeof parsed.configFingerprint === "string" &&
      (parsed.platform === "darwin" ||
        parsed.platform === "win32" ||
        parsed.platform === "linux" ||
        parsed.platform === "web")
    ) {
      return {
        verifiedAt: parsed.verifiedAt,
        platform: parsed.platform,
        configFingerprint: parsed.configFingerprint,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function savePreflightVerified(
  status: ByokStatus | null,
  platform: PreflightPlatform,
  storage?: Pick<Storage, "setItem">,
): PreflightVerificationRecord | null {
  const store =
    storage ??
    (typeof window !== "undefined" && typeof localStorage !== "undefined"
      ? localStorage
      : null);
  if (!store) return null;
  const record: PreflightVerificationRecord = {
    verifiedAt: Date.now(),
    platform,
    configFingerprint: computeByokFingerprint(status),
  };
  try {
    store.setItem(PREFLIGHT_STORAGE_KEY, JSON.stringify(record));
    return record;
  } catch {
    return null;
  }
}

export function clearPreflightVerified(
  storage?: Pick<Storage, "removeItem">,
): void {
  const store =
    storage ??
    (typeof window !== "undefined" && typeof localStorage !== "undefined"
      ? localStorage
      : null);
  if (!store) return;
  try {
    store.removeItem(PREFLIGHT_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function isPreflightDismissed(
  storage?: Pick<Storage, "getItem">,
): boolean {
  const store =
    storage ??
    (typeof window !== "undefined" && typeof localStorage !== "undefined"
      ? localStorage
      : null);
  if (!store) return false;
  try {
    return store.getItem(PREFLIGHT_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function savePreflightDismissed(
  storage?: Pick<Storage, "setItem">,
): void {
  const store =
    storage ??
    (typeof window !== "undefined" && typeof localStorage !== "undefined"
      ? localStorage
      : null);
  if (!store) return;
  try {
    store.setItem(PREFLIGHT_DISMISSED_KEY, "1");
  } catch {
    /* ignore */
  }
}

export function isPreflightVerified(
  status: ByokStatus | null,
  platform: PreflightPlatform,
  storage?: Pick<Storage, "getItem">,
): boolean {
  if (!status || !status.openai) return false;
  const sttReady =
    status.sttProvider === "deepgram"
      ? Boolean(status.deepgram)
      : status.openaiStt
        ? status.openaiStt.effectiveKeyConfigured
        : true;
  if (!sttReady) return false;

  const record = loadPreflightVerification(storage);
  if (!record) return false;
  if (record.platform !== platform) return false;
  return record.configFingerprint === computeByokFingerprint(status);
}

export function computeRmsFromTimeDomain(buffer: Uint8Array): number {
  if (buffer.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < buffer.length; i++) {
    const v = (buffer[i] - 128) / 128;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / buffer.length);
}

export function rmsToDisplayLevel(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  return Math.min(1, rms * 4.5);
}

export function rmsToDbLabel(rms: number): string {
  if (!Number.isFinite(rms) || rms <= 0.0001) return "0.0 dB";
  const db = 20 * Math.log10(rms);
  const clamped = Math.max(-60, Math.min(0, db));
  return `${clamped.toFixed(1)} dB`;
}

export function levelToSegmentCount(level: number, totalSegments = 16): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  return Math.max(
    0,
    Math.min(totalSegments, Math.round(level * totalSegments)),
  );
}
