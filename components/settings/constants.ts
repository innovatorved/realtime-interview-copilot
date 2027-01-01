import type { StatusIndicatorVariant } from "@/components/ui/status-indicator";
import type { UpdaterStatusPayload } from "@/electron";
import type { ReasoningEffort } from "@/lib/byok-local";

export type SettingsSection =
  | "llm"
  | "stt"
  | "prompts"
  | "shortcuts"
  | "privacy"
  | "updates"
  | "help";
export type LlmPreset = "openai" | "compatible";

export const OAI_DEFAULT_BASE = "https://api.openai.com/v1";
export const OAI_DEFAULT_MODEL = "gpt-6-luna";
export const OAI_DEFAULT_MAX_TOKENS = 2048;
export const OAI_MODEL_CHIPS = [
  "gpt-6-luna",
  "gpt-6.1-terra",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
];

export interface CompatibleProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  modelChips?: string[];
}

export const COMPATIBLE_PROVIDER_PRESETS: CompatibleProviderPreset[] = [
  {
    id: "groq",
    label: "Groq (Free)",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    modelChips: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-6-luna",
    modelChips: ["openai/gpt-6-luna", "google/gemini-3.8-flash"],
  },
  {
    id: "gemini",
    label: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.8-flash",
    modelChips: [
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
      "gemini-4-hydrogen",
    ],
  },
  {
    id: "ollama",
    label: "Ollama (Local)",
    baseUrl: "http://localhost:11434/v1",
    model: "qwen2.5-coder",
  },
];

export const PROVIDER_DOCS_URL =
  "https://github.com/innovatorved/realtime-interview-copilot/blob/main/docs/providers.md";

export const REASONING_OPTIONS: { value: ReasoningEffort; label: string }[] = [
  { value: "off", label: "Default (model standard)" },
  { value: "none", label: "None" },
  { value: "minimal", label: "Minimal (fastest)" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "X-High" },
  { value: "max", label: "Max" },
];

export const OAI_STT_DEFAULT_MODEL = "gpt-live-transcribe";
export const OAI_STT_MODEL_OPTIONS = [
  {
    value: "gpt-live-transcribe",
    label: "gpt-live-transcribe (live streaming, default)",
  },
  {
    value: "gpt-transcribe",
    label: "gpt-transcribe (file / batch)",
  },
  { value: "whisper-1", label: "whisper-1 (compatible / legacy)" },
  { value: "__custom__", label: "Custom…" },
];

export const DG_DEFAULT_BASE = "https://api.deepgram.com";
export const DG_DEFAULT_MODEL = "nova-3";
export const DG_DEFAULT_LANGUAGE = "multi";
export const DG_MODEL_OPTIONS = [
  { value: "nova-3", label: "Nova-3 (latest, multilingual)" },
  { value: "nova-2", label: "Nova-2" },
  { value: "nova-3-general", label: "Nova-3 General" },
  { value: "nova-2-meeting", label: "Nova-2 Meeting" },
  { value: "__custom__", label: "Custom…" },
];
export const DG_LANGUAGE_OPTIONS = [
  { value: "multi", label: "Auto (multi-language)" },
  { value: "en", label: "English" },
  { value: "en-US", label: "English (US)" },
  { value: "en-GB", label: "English (UK)" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
  { value: "pt", label: "Portuguese" },
  { value: "hi", label: "Hindi" },
  { value: "ja", label: "Japanese" },
  { value: "ko", label: "Korean" },
  { value: "it", label: "Italian" },
  { value: "nl", label: "Dutch" },
  { value: "pl", label: "Polish" },
  { value: "ru", label: "Russian" },
  { value: "tr", label: "Turkish" },
];

export function getSettingsUpdateStatus(
  updaterStateType: UpdaterStatusPayload["type"] | null,
): { variant: StatusIndicatorVariant; label: string } | undefined {
  if (updaterStateType === "downloaded") {
    return { variant: "downloaded", label: "Update ready to install" };
  }
  if (updaterStateType === "downloading") {
    return { variant: "updating", label: "Downloading update" };
  }
  if (updaterStateType === "available") {
    return { variant: "updating", label: "Update available" };
  }
  return undefined;
}
