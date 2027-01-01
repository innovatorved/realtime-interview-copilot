"use client";

export const COPILOT_SYSTEM_PROMPT_KEY = "rcl-copilot-system-prompt";
export const SUMMARIZER_SYSTEM_PROMPT_KEY = "rcl-summarizer-system-prompt";
export const ASK_SYSTEM_PROMPT_KEY = "rcl-ask-system-prompt";
const RESPONSE_PREFERENCES_KEY = "rcl-response-preferences";
export const RESPONSE_PREFERENCES_UPDATED_EVENT =
  "response-preferences:updated";

export type AnswerLength = "concise" | "default" | "detailed";
export type ResponseTone = "direct" | "conversational" | "executive";
export type PromptMode = "copilot" | "summarizer" | "ask";

export interface ResponsePreferences {
  answerLength: AnswerLength;
  tone: ResponseTone;
  answerLanguage: string;
  codingLanguage: string;
}

export const DEFAULT_RESPONSE_PREFERENCES: ResponsePreferences = {
  answerLength: "default",
  tone: "direct",
  answerLanguage: "auto",
  codingLanguage: "auto",
};

export const ANSWER_LENGTH_OPTIONS: ReadonlyArray<{
  value: AnswerLength;
  label: string;
  hint: string;
}> = [
  { value: "concise", label: "Concise", hint: "~20-35s spoken" },
  { value: "default", label: "Default", hint: "~45-90s spoken" },
  { value: "detailed", label: "Detailed", hint: "~90-150s spoken" },
];

export const RESPONSE_TONE_OPTIONS: ReadonlyArray<{
  value: ResponseTone;
  label: string;
}> = [
  { value: "direct", label: "Direct" },
  { value: "conversational", label: "Conversational" },
  { value: "executive", label: "Executive" },
];

export const ANSWER_LANGUAGE_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: "auto", label: "Auto (match transcript)" },
  { value: "English", label: "English" },
  { value: "Spanish", label: "Spanish" },
  { value: "French", label: "French" },
  { value: "German", label: "German" },
  { value: "Portuguese", label: "Portuguese" },
  { value: "Hindi", label: "Hindi" },
  { value: "Japanese", label: "Japanese" },
  { value: "Korean", label: "Korean" },
  { value: "Mandarin Chinese", label: "Mandarin Chinese" },
  { value: "Italian", label: "Italian" },
  { value: "Dutch", label: "Dutch" },
  { value: "Arabic", label: "Arabic" },
];

export const CODING_LANGUAGE_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: "auto", label: "Auto (infer from context)" },
  { value: "Python", label: "Python" },
  { value: "TypeScript", label: "TypeScript" },
  { value: "JavaScript", label: "JavaScript" },
  { value: "Go", label: "Go" },
  { value: "Java", label: "Java" },
  { value: "C++", label: "C++" },
  { value: "C#", label: "C#" },
  { value: "Rust", label: "Rust" },
  { value: "SQL", label: "SQL" },
  { value: "Swift", label: "Swift" },
  { value: "Kotlin", label: "Kotlin" },
];

const VALID_ANSWER_LENGTHS = new Set<AnswerLength>([
  "concise",
  "default",
  "detailed",
]);
const VALID_RESPONSE_TONES = new Set<ResponseTone>([
  "direct",
  "conversational",
  "executive",
]);

export function normalizeResponsePreferences(
  raw: unknown,
): ResponsePreferences {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_RESPONSE_PREFERENCES };
  }
  const obj = raw as Partial<Record<keyof ResponsePreferences, unknown>>;
  const answerLength =
    typeof obj.answerLength === "string" &&
    VALID_ANSWER_LENGTHS.has(obj.answerLength as AnswerLength)
      ? (obj.answerLength as AnswerLength)
      : DEFAULT_RESPONSE_PREFERENCES.answerLength;
  const tone =
    typeof obj.tone === "string" &&
    VALID_RESPONSE_TONES.has(obj.tone as ResponseTone)
      ? (obj.tone as ResponseTone)
      : DEFAULT_RESPONSE_PREFERENCES.tone;
  const answerLanguage =
    typeof obj.answerLanguage === "string" && obj.answerLanguage.trim()
      ? obj.answerLanguage.trim()
      : DEFAULT_RESPONSE_PREFERENCES.answerLanguage;
  const codingLanguage =
    typeof obj.codingLanguage === "string" && obj.codingLanguage.trim()
      ? obj.codingLanguage.trim()
      : DEFAULT_RESPONSE_PREFERENCES.codingLanguage;

  return {
    answerLength,
    tone,
    answerLanguage,
    codingLanguage,
  };
}

function isDefaultResponsePreferences(prefs: ResponsePreferences): boolean {
  return (
    prefs.answerLength === DEFAULT_RESPONSE_PREFERENCES.answerLength &&
    prefs.tone === DEFAULT_RESPONSE_PREFERENCES.tone &&
    prefs.answerLanguage === DEFAULT_RESPONSE_PREFERENCES.answerLanguage &&
    prefs.codingLanguage === DEFAULT_RESPONSE_PREFERENCES.codingLanguage
  );
}

export function readResponsePreferences(): ResponsePreferences {
  if (typeof window === "undefined") {
    return { ...DEFAULT_RESPONSE_PREFERENCES };
  }
  try {
    const raw = window.localStorage.getItem(RESPONSE_PREFERENCES_KEY);
    if (!raw) return { ...DEFAULT_RESPONSE_PREFERENCES };
    return normalizeResponsePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_RESPONSE_PREFERENCES };
  }
}

export function writeResponsePreferences(prefs: ResponsePreferences): void {
  if (typeof window === "undefined") return;
  const normalized = normalizeResponsePreferences(prefs);
  try {
    if (isDefaultResponsePreferences(normalized)) {
      window.localStorage.removeItem(RESPONSE_PREFERENCES_KEY);
    } else {
      window.localStorage.setItem(
        RESPONSE_PREFERENCES_KEY,
        JSON.stringify(normalized),
      );
    }
  } catch {
    /* ignore storage failures */
  }
  const EventCtor = window.CustomEvent ?? CustomEvent;
  window.dispatchEvent(
    new EventCtor<ResponsePreferences>(RESPONSE_PREFERENCES_UPDATED_EVENT, {
      detail: normalized,
    }),
  );
}

export function formatResponseStyleDirectives(
  prefs?: Partial<ResponsePreferences> | null,
  mode: PromptMode = "copilot",
): string {
  const normalized = normalizeResponsePreferences(prefs);
  const lines: string[] = [];

  if (normalized.answerLength === "concise") {
    lines.push(
      mode === "summarizer"
        ? "- Summary length: Concise. Keep each section to 1-3 short, high-signal bullets."
        : "- Answer length: Concise (~20-35 seconds spoken, ~50-90 words). Lead with the core takeaway and skip secondary elaboration unless code is required.",
    );
  } else if (normalized.answerLength === "detailed") {
    lines.push(
      mode === "summarizer"
        ? "- Summary length: Detailed. Capture comprehensive technical context, trade-offs, metrics, and follow-up details."
        : "- Answer length: Detailed (~90-150 seconds spoken, ~220-360 words). Include deeper reasoning, concrete trade-offs, edge cases, and examples.",
    );
  }

  if (normalized.tone === "conversational") {
    lines.push(
      "- Tone: Conversational — warm, natural, collaborative phrasing as if speaking casually with a teammate.",
    );
  } else if (normalized.tone === "executive") {
    lines.push(
      "- Tone: Executive — structured, strategic, outcome-focused framing that leads with business impact and high-level takeaways.",
    );
  }

  if (normalized.answerLanguage !== "auto") {
    lines.push(`- Output language: Respond in ${normalized.answerLanguage}.`);
  }

  if (normalized.codingLanguage !== "auto") {
    lines.push(
      `- Coding language: When writing or explaining code, use ${normalized.codingLanguage} and briefly cover time/space complexity unless the interviewer explicitly requires another language.`,
    );
  }

  if (lines.length === 0) return "";
  return `[RESPONSE PREFERENCES]:\n${lines.join("\n")}`;
}

export function readPrompt(key: string): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

export function writePrompt(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    if (value.trim()) {
      window.localStorage.setItem(key, value);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    /* ignore storage failures */
  }
}
