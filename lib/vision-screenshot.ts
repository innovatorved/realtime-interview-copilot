/**
 * Aligns with `parseImageDataUrl` in realtime-worker-api: base64 PNG/JPEG/WebP/GIF only.
 */
const VISION_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;

export type ScreenshotIntentId =
  | "solve"
  | "debug-error"
  | "optimize"
  | "explain";

export interface ScreenshotIntentPreset {
  id: ScreenshotIntentId;
  label: string;
  prompt: string;
}

export const DEFAULT_SCREENSHOT_INTENT_ID: ScreenshotIntentId = "solve";

export const SCREENSHOT_INTENT_PRESETS: readonly ScreenshotIntentPreset[] = [
  {
    id: "solve",
    label: "Solve",
    prompt:
      "Solve the problem shown in this screenshot step by step. Provide a clean, optimal solution with code and complexity analysis if applicable.",
  },
  {
    id: "debug-error",
    label: "Debug error",
    prompt:
      "Identify the root cause of the error or bug shown in this screenshot, explain why it happens, and provide the exact fix.",
  },
  {
    id: "optimize",
    label: "Optimize",
    prompt:
      "Analyze the code or approach in this screenshot and optimize its time and space complexity, readability, and edge-case handling.",
  },
  {
    id: "explain",
    label: "Explain",
    prompt:
      "Analyze this screenshot and explain what's happening clearly and concisely. If it shows an interview question or code, walk through the key concepts.",
  },
] as const;

export function getScreenshotIntentPreset(
  id: ScreenshotIntentId = DEFAULT_SCREENSHOT_INTENT_ID,
): ScreenshotIntentPreset {
  return (
    SCREENSHOT_INTENT_PRESETS.find((preset) => preset.id === id) ??
    SCREENSHOT_INTENT_PRESETS[0]
  );
}

export const VISION_FALLBACK_PROMPT = getScreenshotIntentPreset(
  DEFAULT_SCREENSHOT_INTENT_ID,
).prompt;

/** True when the string is an image data URL the completion worker will accept as `image`. */
export function isVisionScreenshotDataUrl(value: unknown): value is string {
  return typeof value === "string" && VISION_DATA_URL_RE.test(value.trim());
}
