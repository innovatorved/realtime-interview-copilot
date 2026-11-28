"use client";

export const COPILOT_SYSTEM_PROMPT_KEY = "rcl-copilot-system-prompt";
export const ASK_SYSTEM_PROMPT_KEY = "rcl-ask-system-prompt";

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
