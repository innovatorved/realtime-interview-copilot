"use client";

/**
 * Shared client-side browser & platform utilities.
 * Centralizes external-link opening, file downloads, clipboard copying,
 * and editable-target keyboard checks so components stay focused on UI.
 */

export async function openExternalUrl(url: string): Promise<void> {
  if (typeof window === "undefined") return;
  if (window.electronAPI?.openExternal) {
    const ok = await window.electronAPI.openExternal(url);
    if (ok) return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text || typeof navigator === "undefined" || !navigator.clipboard) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function downloadTextFile(
  content: string,
  filename: string,
  mimeType = "text/markdown;charset=utf-8",
): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const INTERACTIVE_TARGET_SELECTOR = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "summary",
  '[role="button"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="checkbox"]',
].join(", ");

export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const candidate = target as Partial<HTMLElement> & {
    parentElement?: HTMLElement | null;
  };
  const el =
    typeof candidate.closest === "function"
      ? (candidate as HTMLElement)
      : (candidate.parentElement ?? null);
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function") {
    if (el.closest(INTERACTIVE_TARGET_SELECTOR)) return true;
    const contentEditableHost = el.closest("[contenteditable]");
    if (contentEditableHost) {
      const attr = contentEditableHost
        .getAttribute?.("contenteditable")
        ?.toLowerCase();
      if (attr !== "false") return true;
    }
    return false;
  }
  const tag = el.tagName?.toUpperCase();
  return (
    tag === "BUTTON" ||
    tag === "A" ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "SUMMARY"
  );
}

export function isEditableTarget(
  target: EventTarget | null,
  options: { includeButtons?: boolean } = {},
): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    el.isContentEditable
  ) {
    return true;
  }
  if (options.includeButtons && (tag === "BUTTON" || tag === "A")) {
    return true;
  }
  return false;
}
