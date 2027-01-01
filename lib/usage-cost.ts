import type { ByokStatus } from "@/lib/byok-local";

export type UsageWindow = "24h" | "7d" | "30d" | "90d";

export const USAGE_WINDOWS: ReadonlyArray<{
  id: UsageWindow;
  label: string;
  chartTitle: string;
}> = [
  { id: "24h", label: "24h", chartTitle: "Activity over 24 hours" },
  { id: "7d", label: "7d", chartTitle: "Activity over 7 days" },
  { id: "30d", label: "30d", chartTitle: "Activity over 30 days" },
  { id: "90d", label: "90d", chartTitle: "Activity over 90 days" },
];

export interface UsageTotals {
  events: number;
  completions?: number;
  sttSessions?: number;
  promptChars: number;
  responseChars: number;
  durationMs: number;
  audioSeconds?: number;
  errors: number;
}

export interface UsagePerActionRow {
  action: string;
  events: number;
  promptChars: number;
  responseChars: number;
  durationMs: number;
  errors: number;
}

export interface UsageProviderSplit {
  llm: { openai: number; openaiCompatible: number };
  stt: { openai: number; deepgram: number };
}

export interface UsagePerModelRow {
  model: string;
  action: string;
  provider: string;
  host?: string | null;
  events: number;
  promptChars: number;
  responseChars: number;
  audioSeconds: number;
  errors: number;
}

export interface UsageTimeseriesPoint {
  bucket: number;
  events: number;
  completions?: number;
  promptChars: number;
  responseChars: number;
  durationMs: number;
  audioSeconds?: number;
  errors: number;
}

export interface UsageMeResponse {
  window: UsageWindow;
  since: string;
  bucketSeconds: number;
  totals: UsageTotals;
  audioSeconds?: number;
  perAction: UsagePerActionRow[];
  providerSplit?: UsageProviderSplit;
  perModel?: UsagePerModelRow[];
  timeseries: UsageTimeseriesPoint[];
}

export interface ModelRate {
  /** USD per 1,000,000 input tokens (approx. chars / 4). */
  inputPerMillionTokens: number;
  /** USD per 1,000,000 output tokens (approx. chars / 4). */
  outputPerMillionTokens: number;
  /** USD per minute of audio transcribed. */
  audioPerMinute: number;
}

export type CustomRateMap = Record<string, ModelRate>;

export const USAGE_RATES_STORAGE_KEY = "ric.usage.rates.v1";

/** Rough character-to-token ratio used for client-side spend estimates. */
export const APPROX_CHARS_PER_TOKEN = 4;

export function isSttAction(action: string): boolean {
  return (
    action === "stt_session" ||
    action === "ask_mic" ||
    action === "deepgram_key"
  );
}

export function isLocalHost(host: string | null | undefined): boolean {
  if (!host) return false;
  const clean = host
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "");
  const hostname = clean.split("/")[0]?.split(":")[0] ?? "";
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "0.0.0.0" ||
    hostname.endsWith(".local")
  );
}

export function getRateKey(
  row: Pick<UsagePerModelRow, "action" | "model" | "provider" | "host">,
): string {
  const kind = isSttAction(row.action) ? "stt" : "llm";
  const scope = (row.host?.trim() || row.provider || "unknown").toLowerCase();
  return `${kind}:${row.model.trim().toLowerCase()}@${scope}`;
}

export function getDefaultModelRate(
  row: Pick<UsagePerModelRow, "action" | "model" | "provider" | "host">,
): ModelRate {
  const host = (row.host ?? "").trim().toLowerCase();
  const provider = (row.provider ?? "").trim().toLowerCase();
  const model = row.model.trim().toLowerCase();

  // Local hosts (e.g. Ollama) default to $0.00.
  if (isLocalHost(host) || host.includes("ollama")) {
    return {
      inputPerMillionTokens: 0,
      outputPerMillionTokens: 0,
      audioPerMinute: 0,
    };
  }

  // STT audio-per-minute defaults.
  if (isSttAction(row.action)) {
    if (
      provider === "deepgram" ||
      host.includes("deepgram") ||
      model.includes("nova") ||
      model.includes("flux")
    ) {
      const rate = model.includes("nova-3") ? 0.0059 : 0.0043;
      return {
        inputPerMillionTokens: 0,
        outputPerMillionTokens: 0,
        audioPerMinute: rate,
      };
    }
    if (model.includes("mini-transcribe")) {
      return {
        inputPerMillionTokens: 0,
        outputPerMillionTokens: 0,
        audioPerMinute: 0.003,
      };
    }
    // OpenAI whisper-1 / gpt-transcribe / gpt-live-transcribe default
    return {
      inputPerMillionTokens: 0,
      outputPerMillionTokens: 0,
      audioPerMinute: 0.006,
    };
  }

  // Groq free tier defaults to $0.00 (users on paid tiers can customize).
  if (host.includes("groq.com")) {
    return {
      inputPerMillionTokens: 0,
      outputPerMillionTokens: 0,
      audioPerMinute: 0,
    };
  }

  // Gemini models
  if (host.includes("googleapis.com") || model.includes("gemini")) {
    if (model.includes("flash-lite")) {
      return {
        inputPerMillionTokens: 0.075,
        outputPerMillionTokens: 0.3,
        audioPerMinute: 0,
      };
    }
    if (model.includes("flash")) {
      return {
        inputPerMillionTokens: 0.15,
        outputPerMillionTokens: 0.6,
        audioPerMinute: 0,
      };
    }
    return {
      inputPerMillionTokens: 1.25,
      outputPerMillionTokens: 5.0,
      audioPerMinute: 0,
    };
  }

  // OpenAI & OpenAI-family models
  if (model.includes("4o-mini") || model.includes("gpt-oss")) {
    return {
      inputPerMillionTokens: 0.15,
      outputPerMillionTokens: 0.6,
      audioPerMinute: 0,
    };
  }
  if (model.includes("gpt-4o")) {
    return {
      inputPerMillionTokens: 2.5,
      outputPerMillionTokens: 10.0,
      audioPerMinute: 0,
    };
  }
  if (
    provider === "openai" ||
    host === "api.openai.com" ||
    model.startsWith("gpt-")
  ) {
    return {
      inputPerMillionTokens: 1.25,
      outputPerMillionTokens: 5.0,
      audioPerMinute: 0,
    };
  }

  // Generic OpenAI-compatible fallback
  return {
    inputPerMillionTokens: 0.5,
    outputPerMillionTokens: 1.5,
    audioPerMinute: 0,
  };
}

function sanitizeRateNumber(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

export function loadCustomRates(): CustomRateMap {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return {};
  }
  try {
    const raw = localStorage.getItem(USAGE_RATES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: CustomRateMap = {};
    for (const [key, val] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (!val || typeof val !== "object" || Array.isArray(val)) continue;
      const obj = val as Record<string, unknown>;
      out[key] = {
        inputPerMillionTokens: sanitizeRateNumber(obj.inputPerMillionTokens, 0),
        outputPerMillionTokens: sanitizeRateNumber(
          obj.outputPerMillionTokens,
          0,
        ),
        audioPerMinute: sanitizeRateNumber(obj.audioPerMinute, 0),
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveCustomRates(rates: CustomRateMap): void {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return;
  }
  try {
    const keys = Object.keys(rates);
    if (keys.length === 0) {
      localStorage.removeItem(USAGE_RATES_STORAGE_KEY);
      return;
    }
    localStorage.setItem(USAGE_RATES_STORAGE_KEY, JSON.stringify(rates));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function resetCustomRates(): void {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.removeItem(USAGE_RATES_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function resolveModelRate(
  row: Pick<UsagePerModelRow, "action" | "model" | "provider" | "host">,
  customRates: CustomRateMap,
): ModelRate {
  const key = getRateKey(row);
  return customRates[key] ?? getDefaultModelRate(row);
}

export function estimateRowCost(
  row: UsagePerModelRow,
  customRates: CustomRateMap,
): number {
  const rate = resolveModelRate(row, customRates);
  if (isSttAction(row.action)) {
    const minutes = Math.max(0, row.audioSeconds) / 60;
    return minutes * rate.audioPerMinute;
  }
  const inputTokens = Math.max(0, row.promptChars) / APPROX_CHARS_PER_TOKEN;
  const outputTokens = Math.max(0, row.responseChars) / APPROX_CHARS_PER_TOKEN;
  return (
    (inputTokens / 1_000_000) * rate.inputPerMillionTokens +
    (outputTokens / 1_000_000) * rate.outputPerMillionTokens
  );
}

export function estimateTotalCost(
  rows: readonly UsagePerModelRow[],
  customRates: CustomRateMap,
): number {
  return rows.reduce((sum, row) => sum + estimateRowCost(row, customRates), 0);
}

export function formatUsdEstimate(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount > 0 && amount < 0.01) return "<$0.01";
  return `$${amount.toFixed(2)}`;
}

export function formatAudioMinutes(audioSeconds: number): string {
  if (!Number.isFinite(audioSeconds) || audioSeconds <= 0) return "0 min";
  const minutes = audioSeconds / 60;
  if (minutes < 1) return "<1 min";
  return `${Math.round(minutes)} min`;
}

export function getProviderDisplayName(
  provider: string,
  host?: string | null,
): string {
  const h = (host ?? "").trim().toLowerCase();
  if (isLocalHost(h) || h.includes("ollama")) return "Ollama Local";
  if (h.includes("openrouter.ai")) return "OpenRouter";
  if (h.includes("groq.com")) return "Groq";
  if (h.includes("googleapis.com")) return "Gemini";
  if (h.includes("deepgram.com") || provider === "deepgram") return "Deepgram";
  if (h === "api.openai.com" || provider === "openai") return "OpenAI";
  if (h.length > 0) return h;
  if (provider === "openai_compatible") return "OpenAI-Compatible";
  return provider || "Unknown";
}

export interface ProviderBillingLink {
  id: string;
  label: string;
  url: string;
}

export const KNOWN_BILLING_LINKS: Record<string, ProviderBillingLink> = {
  openai: {
    id: "openai",
    label: "OpenAI Billing",
    url: "https://platform.openai.com/settings/organization/billing/overview",
  },
  deepgram: {
    id: "deepgram",
    label: "Deepgram Console",
    url: "https://console.deepgram.com/",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter Credits",
    url: "https://openrouter.ai/settings/credits",
  },
  groq: {
    id: "groq",
    label: "Groq Console",
    url: "https://console.groq.com/settings/billing",
  },
  gemini: {
    id: "gemini",
    label: "Google AI Studio",
    url: "https://aistudio.google.com/apikey",
  },
};

function detectBillingIdsFromHost(
  host: string | null | undefined,
  provider?: string,
): string | null {
  const h = (host ?? "").trim().toLowerCase();
  if (isLocalHost(h) || h.includes("ollama")) return null;
  if (h.includes("openrouter.ai")) return "openrouter";
  if (h.includes("groq.com")) return "groq";
  if (h.includes("googleapis.com")) return "gemini";
  if (h.includes("deepgram.com") || provider === "deepgram") return "deepgram";
  if (h.includes("openai.com") || provider === "openai") return "openai";
  return null;
}

export function getProviderBillingLinks(
  status: ByokStatus | null,
  perModel: readonly UsagePerModelRow[],
): ProviderBillingLink[] {
  const ids = new Set<string>();

  if (status?.openai?.host) {
    const id = detectBillingIdsFromHost(status.openai.host);
    if (id) ids.add(id);
  }
  for (const p of status?.llmProviders ?? []) {
    const id = detectBillingIdsFromHost(p.host);
    if (id) ids.add(id);
  }
  if (status?.deepgram) {
    ids.add("deepgram");
  }
  if (status?.openaiStt?.host) {
    const id = detectBillingIdsFromHost(status.openaiStt.host);
    if (id) ids.add(id);
  }

  for (const row of perModel) {
    const id = detectBillingIdsFromHost(row.host, row.provider);
    if (id) ids.add(id);
  }

  // Always show OpenAI & Deepgram shortcuts as sensible defaults when none detected.
  if (ids.size === 0) {
    ids.add("openai");
    ids.add("deepgram");
  }

  const orderedIds = ["openai", "deepgram", "openrouter", "groq", "gemini"];
  return orderedIds
    .filter((id) => ids.has(id))
    .map((id) => KNOWN_BILLING_LINKS[id])
    .filter((link): link is ProviderBillingLink => Boolean(link));
}

export interface DensifiedBucket {
  index: number;
  startMs: number;
  completions: number;
  audioMinutes: number;
  events: number;
  label: string;
}

export function densifyTimeseries(
  sinceIso: string,
  bucketSeconds: number,
  window: UsageWindow,
  series: readonly UsageTimeseriesPoint[],
  nowMs: number = Date.now(),
): DensifiedBucket[] {
  const startMs = Date.parse(sinceIso);
  const safeStartMs = Number.isFinite(startMs)
    ? startMs
    : nowMs - 30 * 86_400_000;
  const safeBucketSec = Math.max(60, Math.floor(bucketSeconds || 86_400));
  const rawBucketCount = Math.max(
    1,
    Math.ceil((nowMs - safeStartMs) / (safeBucketSec * 1000)),
  );
  const bucketCount = Math.min(32, Math.max(12, rawBucketCount));

  const byBucket = new Map<
    number,
    { completions: number; audioSeconds: number; events: number }
  >();
  for (const point of series) {
    const idx = Math.max(
      0,
      Math.min(bucketCount - 1, Math.floor(point.bucket)),
    );
    const prev = byBucket.get(idx) ?? {
      completions: 0,
      audioSeconds: 0,
      events: 0,
    };
    const completions =
      typeof point.completions === "number" ? point.completions : point.events;
    const audioSeconds =
      typeof point.audioSeconds === "number" ? point.audioSeconds : 0;
    byBucket.set(idx, {
      completions: prev.completions + completions,
      audioSeconds: prev.audioSeconds + audioSeconds,
      events: prev.events + point.events,
    });
  }

  const out: DensifiedBucket[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const bucketStart = safeStartMs + i * safeBucketSec * 1000;
    const entry = byBucket.get(i);
    const d = new Date(bucketStart);
    const label =
      window === "24h"
        ? d.toLocaleTimeString("en-US", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          })
        : d.toLocaleDateString("en-US", {
            month: "short",
            day: "2-digit",
          });
    out.push({
      index: i,
      startMs: bucketStart,
      completions: entry?.completions ?? 0,
      audioMinutes: (entry?.audioSeconds ?? 0) / 60,
      events: entry?.events ?? 0,
      label,
    });
  }
  return out;
}
