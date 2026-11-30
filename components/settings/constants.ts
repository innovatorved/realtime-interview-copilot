import type { ReasoningEffort } from "@/lib/byok-local";

export type SettingsSection = "llm" | "stt" | "prompts" | "privacy" | "updates";
export type LlmPreset = "openai" | "compatible";

export const OAI_DEFAULT_BASE = "https://api.openai.com/v1";
export const OAI_DEFAULT_MODEL = "gpt-4o-mini";
export const OAI_DEFAULT_MAX_TOKENS = 2048;
export const OAI_MODEL_CHIPS = [
  "gpt-4o-mini",
  "gpt-4o",
  "gpt-4.1-mini",
  "o4-mini",
];

export interface CompatibleProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
}

export const COMPATIBLE_PROVIDER_PRESETS: CompatibleProviderPreset[] = [
  {
    id: "groq",
    label: "Groq (Free)",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4o-mini",
  },
  {
    id: "gemini",
    label: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash",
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
  { value: "off", label: "Off (default)" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

export const OAI_STT_DEFAULT_MODEL = "gpt-4o-mini-transcribe";
export const OAI_STT_MODEL_OPTIONS = [
  {
    value: "gpt-4o-mini-transcribe",
    label: "gpt-4o-mini-transcribe (fast, default)",
  },
  {
    value: "gpt-4o-transcribe",
    label: "gpt-4o-transcribe (highest accuracy)",
  },
  { value: "whisper-1", label: "whisper-1 (legacy / compatible)" },
  { value: "__custom__", label: "Custom…" },
];

export const DG_DEFAULT_BASE = "https://api.deepgram.com";
export const DG_DEFAULT_MODEL = "nova-3";
export const DG_MODEL_OPTIONS = [
  { value: "nova-3", label: "Nova-3 (latest, multilingual)" },
  { value: "nova-2", label: "Nova-2" },
  { value: "nova-3-general", label: "Nova-3 General" },
  { value: "nova-2-meeting", label: "Nova-2 Meeting" },
  { value: "__custom__", label: "Custom…" },
];
