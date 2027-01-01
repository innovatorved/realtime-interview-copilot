/**
 * Browser-native Web Speech API utilities for reading copilot answers aloud.
 */

export const READ_ALOUD_STORAGE_KEY = "ric_read_aloud_settings";

export const READ_ALOUD_RATES = [0.85, 1, 1.25, 1.5] as const;

export interface ReadAloudSettings {
  autoReadAloud: boolean;
  rate: number;
  voiceURI: string;
}

export const DEFAULT_READ_ALOUD_SETTINGS: ReadAloudSettings = {
  autoReadAloud: false,
  rate: 1,
  voiceURI: "",
};

const MIN_RATE = 0.5;
const MAX_RATE = 2;

export function normalizeReadAloudRate(rate: unknown): number {
  if (typeof rate !== "number" || !Number.isFinite(rate)) {
    return DEFAULT_READ_ALOUD_SETTINGS.rate;
  }
  return Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
}

export function readReadAloudSettings(): ReadAloudSettings {
  if (typeof window === "undefined") {
    return { ...DEFAULT_READ_ALOUD_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(READ_ALOUD_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_READ_ALOUD_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<ReadAloudSettings> | null;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_READ_ALOUD_SETTINGS };
    }
    return {
      autoReadAloud: Boolean(parsed.autoReadAloud),
      rate: normalizeReadAloudRate(parsed.rate),
      voiceURI: typeof parsed.voiceURI === "string" ? parsed.voiceURI : "",
    };
  } catch {
    return { ...DEFAULT_READ_ALOUD_SETTINGS };
  }
}

export function writeReadAloudSettings(settings: ReadAloudSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      READ_ALOUD_STORAGE_KEY,
      JSON.stringify({
        autoReadAloud: Boolean(settings.autoReadAloud),
        rate: normalizeReadAloudRate(settings.rate),
        voiceURI:
          typeof settings.voiceURI === "string" ? settings.voiceURI : "",
      }),
    );
  } catch {
    /* quota / private mode unavailable */
  }
}

/**
 * Strip Markdown syntax so Web Speech reads natural prose instead of
 * punctuation, code fences, or raw URLs.
 */
export function stripMarkdownForSpeech(markdown: string): string {
  if (!markdown) return "";

  let text = markdown.replace(/\r\n/g, "\n");

  // Remove fenced code blocks (```...``` and ~~~...~~~) completely so raw code is not read aloud.
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/~~~[\s\S]*?~~~/g, " ");

  // Replace Markdown images ![alt](url) with alt text (or empty).
  text = text.replace(/!\[([^\]]*)\]\((?:[^()\s]+|\([^()]*\))*\)/g, "$1");

  // Keep link labels from [label](url) and remove the URL target.
  text = text.replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^()]*\))*\)/g, "$1");

  // Remove reference-style link definitions: [id]: https://...
  text = text.replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, " ");

  // Remove autolinks <https://...>
  text = text.replace(/<https?:\/\/[^>\s]+>/gi, " ");

  // Remove raw URLs (http(s)://... and www....)
  text = text.replace(/\bhttps?:\/\/[^\s)<>]+/gi, " ");
  text = text.replace(/\bwww\.[^\s)<>]+/gi, " ");

  // Strip inline backticks while preserving the identifier text inside.
  text = text.replace(/`+([^`]+)`+/g, "$1");

  // Strip ATX heading hashes (#, ##, ###, ...) at line starts.
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");

  // Strip horizontal rules.
  text = text.replace(/^\s*([-*_])(?:\s*\1){2,}\s*$/gm, " ");

  // Strip blockquote markers.
  text = text.replace(/^\s*>\s?/gm, "");

  // Strip unordered list bullets (-, *, +) at line starts.
  text = text.replace(/^\s*[-*+]\s+/gm, "");

  // Strip table separator rows and pipe delimiters.
  text = text.replace(
    /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/gm,
    " ",
  );
  text = text.replace(/\|/g, " ");

  // Strip emphasis and strikethrough markers (**, __, *, _, ~~).
  text = text.replace(/(\*\*|__|~~)(.*?)\1/g, "$2");
  text = text.replace(/(^|[^\w])(\*|_)([^*_\n]+)\2(?=[^\w]|$)/g, "$1$3");

  // Clean up any leftover lone emphasis / backtick characters.
  text = text.replace(/[`*_~]+/g, (match) => (match.length >= 2 ? "" : match));

  // Collapse whitespace and newlines into single spaces.
  return text.replace(/\s+/g, " ").trim();
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof window.speechSynthesis.speak === "function" &&
    typeof window.speechSynthesis.cancel === "function" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export function getSpeechSynthesisVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSynthesisSupported()) return [];
  try {
    const voices = window.speechSynthesis.getVoices();
    return Array.isArray(voices) ? voices : [];
  } catch {
    return [];
  }
}

export function cancelSpeech(): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore speechSynthesis cancel errors */
  }
}
