import * as React from "react";
import { cn } from "@/lib/utils";

interface KbdProps extends React.HTMLAttributes<HTMLSpanElement> {
  /**
   * Sequence of keys to render. Pass either literal labels ("Esc", "↵",
   * "A") or one of the platform-aware tokens which automatically render
   * the right glyph per OS:
   *
   *   - `"Mod"`   → ⌘ on Mac, `Ctrl` on Windows/Linux
   *   - `"Alt"`   → ⌥ on Mac, `Alt` on Windows/Linux
   *   - `"Shift"` → ⇧ on Mac, `Shift` on Windows/Linux
   *   - `"Ctrl"`  → ⌃ on Mac, `Ctrl` on Windows/Linux (kept distinct from
   *                Mod for shortcuts that must be Ctrl on BOTH platforms,
   *                e.g. our Ctrl+Space mic toggle)
   *
   * Existing literals like the bare `"⌘"`, `"⇧"`, `"⌥"` characters are
   * also translated so older call sites don't need to be updated.
   * Each key is rendered in its own pill; passing a single string also works.
   */
  keys: string | string[];
  /**
   * Visual density. `xs` is for the in-row hint next to small buttons,
   * `sm` is for the suggestion bar / empty-state hints.
   */
  size?: "xs" | "sm";
  /**
   * Expose the keyboard shortcut to assistive technology using a visually
   * hidden spoken label while keeping the visual `<kbd>` pills decorative.
   * Defaults to `false` so inline hints next to labeled buttons remain silent.
   */
  accessible?: boolean;
}

const sizeClasses: Record<NonNullable<KbdProps["size"]>, string> = {
  // text-[10px] is the existing convention used throughout the app for the
  // tiny inline hints next to icon buttons (camera/send). text-xs is used
  // for the empty-state suggestion bar.
  xs: "text-[10px] px-1 py-0.5 min-w-[14px] h-[14px]",
  sm: "text-[11px] px-1.5 py-0.5 min-w-[16px] h-[16px]",
};

/**
 * Cheap, SSR-safe Mac detection. Defaults to non-Mac on the server so the
 * first paint matches the more common Windows/Linux audience; the next
 * effect tick will hydrate the correct glyphs on Mac clients.
 *
 * Checks Electron's preload `platform` first when present so desktop builds
 * and settings views always agree with `<Kbd>`. Falls back to
 * `navigator.platform` and `navigator.userAgent` in browser contexts.
 */
function detectMac(): boolean {
  if (typeof window !== "undefined" && window.electronAPI?.platform) {
    return window.electronAPI.platform === "darwin";
  }
  if (typeof navigator === "undefined") return false;
  const platform = (navigator.platform ?? "").toLowerCase();
  if (platform.includes("mac")) return true;
  const ua = (navigator.userAgent ?? "").toLowerCase();
  return ua.includes("mac") && !ua.includes("windows");
}

const noopSubscribe = () => () => {};

/**
 * SSR-safe platform detection hook shared between `<Kbd>` and settings views
 * so visual keycaps and accessible labels always agree without hydration
 * mismatches.
 */
export function useIsMac(): boolean {
  return React.useSyncExternalStore(noopSubscribe, detectMac, () => false);
}

function translateKey(key: string, isMac: boolean): string {
  // Normalise legacy literal Mac glyphs so existing call sites that pass
  // "⌘"/"⇧"/"⌥" get the right thing on Windows for free.
  switch (key) {
    case "Mod":
    case "⌘":
    case "Cmd":
      return isMac ? "⌘" : "Ctrl";
    case "Alt":
    case "⌥":
    case "Option":
      return isMac ? "⌥" : "Alt";
    case "Shift":
    case "⇧":
      return isMac ? "⇧" : "Shift";
    case "Ctrl":
    case "Control":
      return isMac ? "⌃" : "Ctrl";
    case "Enter":
    case "Return":
      return "↵";
    case "Backspace":
      return isMac ? "⌫" : "Bksp";
    default:
      return key;
  }
}

function translateAccessibleKey(key: string, isMac: boolean): string | null {
  switch (key) {
    case "…":
    case "...":
      return null;
    case "Mod":
    case "⌘":
    case "Cmd":
    case "Command":
      return isMac ? "Command" : "Control";
    case "Alt":
    case "⌥":
    case "Option":
      return isMac ? "Option" : "Alt";
    case "Shift":
    case "⇧":
      return "Shift";
    case "Ctrl":
    case "Control":
    case "⌃":
      return "Control";
    case "Enter":
    case "Return":
    case "↵":
      return "Enter";
    case "Esc":
    case "Escape":
      return "Escape";
    case "Backspace":
    case "⌫":
    case "Bksp":
      return "Backspace";
    case "Delete":
    case "Del":
      return "Delete";
    case "Space":
    case " ":
      return "Space";
    case "Tab":
      return "Tab";
    case "↑":
    case "Up":
    case "ArrowUp":
      return "Up Arrow";
    case "↓":
    case "Down":
    case "ArrowDown":
      return "Down Arrow";
    case "←":
    case "Left":
    case "ArrowLeft":
      return "Left Arrow";
    case "→":
    case "Right":
    case "ArrowRight":
      return "Right Arrow";
    case "PageUp":
      return "Page Up";
    case "PageDown":
      return "Page Down";
    default:
      return key.trim() ? key : null;
  }
}

/**
 * Convert a key tuple into the human-readable shortcut string used inside
 * `title` tooltips (e.g. `["Mod","Shift","1"]` on Mac → `"⌘⇧1"`, on
 * Windows → `"Ctrl+Shift+1"`). Exported because button `title` text wants
 * to stay in sync with the visual Kbd pills.
 */
export function formatShortcut(
  keys: string | string[],
  options: { isMac?: boolean } = {},
): string {
  const isMac = options.isMac ?? detectMac();
  const arr = typeof keys === "string" ? [keys] : keys;
  const labels = arr.map((k) => translateKey(k, isMac));
  // Mac convention is to render glyph keys with no separator (⌘⇧1),
  // Windows/Linux uses `+` between word keys (Ctrl+Shift+1) for legibility.
  return isMac ? labels.join("") : labels.join("+");
}

/**
 * Convert a key tuple into a screen-reader-friendly spoken string
 * (e.g. `["Mod","Shift","E"]` on Mac → `"Command + Shift + E"`, on
 * Windows/Linux → `"Control + Shift + E"`). Omits recorder ellipsis
 * placeholders (`"…"`) cleanly.
 */
export function formatAccessibleShortcut(
  keys: string | string[],
  options: { isMac?: boolean } = {},
): string {
  const isMac = options.isMac ?? detectMac();
  const arr = typeof keys === "string" ? [keys] : keys;
  return arr
    .map((k) => translateAccessibleKey(k, isMac))
    .filter((k): k is string => Boolean(k))
    .join(" + ");
}

function translateAriaKeyShortcut(key: string, isMac: boolean): string | null {
  switch (key) {
    case "…":
    case "...":
      return null;
    case "Mod":
    case "⌘":
    case "Cmd":
    case "Command":
      return isMac ? "Meta" : "Control";
    case "Alt":
    case "⌥":
    case "Option":
      return "Alt";
    case "Shift":
    case "⇧":
      return "Shift";
    case "Ctrl":
    case "Control":
    case "⌃":
      return "Control";
    case "Enter":
    case "Return":
    case "↵":
      return "Enter";
    case "Esc":
    case "Escape":
      return "Escape";
    case "Backspace":
    case "⌫":
    case "Bksp":
      return "Backspace";
    case "Delete":
    case "Del":
      return "Delete";
    case "Space":
    case " ":
      return "Space";
    case "Tab":
      return "Tab";
    case "↑":
    case "Up":
    case "ArrowUp":
      return "ArrowUp";
    case "↓":
    case "Down":
    case "ArrowDown":
      return "ArrowDown";
    case "←":
    case "Left":
    case "ArrowLeft":
      return "ArrowLeft";
    case "→":
    case "Right":
    case "ArrowRight":
      return "ArrowRight";
    default:
      return key.trim() ? key.trim() : null;
  }
}

/**
 * Convert a key tuple into a WAI-ARIA `aria-keyshortcuts` value
 * (e.g. `["Ctrl", "Space"]` → `"Control+Space"`, `["Mod", "Shift", "1"]` →
 * `"Meta+Shift+1"` on Mac or `"Control+Shift+1"` on Windows/Linux).
 */
export function formatAriaKeyShortcuts(
  keys: string | string[],
  options: { isMac?: boolean } = {},
): string {
  const isMac = options.isMac ?? detectMac();
  const arr = typeof keys === "string" ? [keys] : keys;
  return arr
    .map((k) => translateAriaKeyShortcut(k, isMac))
    .filter((k): k is string => Boolean(k))
    .join("+");
}

/**
 * Tiny `<kbd>` pill primitive — standardises every keyboard-shortcut hint
 * across Ask AI, Copilot, CompactCopilot and the title bar tabs.
 *
 * Visual rule: subtle by default so it never competes with the icon /
 * label it sits next to. The pill picks up the parent text colour via
 * `text-current` so the surrounding button can drive emphasis on hover.
 */
export function Kbd({
  keys,
  size = "xs",
  accessible = false,
  className,
  ...rest
}: KbdProps) {
  const isMac = useIsMac();
  const arr = typeof keys === "string" ? [keys] : keys;
  const spoken = accessible
    ? formatAccessibleShortcut(arr, { isMac })
    : undefined;
  return (
    <span
      aria-hidden={accessible ? undefined : "true"}
      className={cn(
        "inline-flex items-center gap-0.5 text-current font-mono leading-none select-none",
        className,
      )}
      {...rest}
    >
      {arr.map((key, i) => {
        const label = translateKey(key, isMac);
        const widePad = label.length > 1;
        return (
          <kbd
            // biome-ignore lint/suspicious/noArrayIndexKey: keys are a small fixed tuple from props
            key={i}
            aria-hidden={accessible ? "true" : undefined}
            className={cn(
              "inline-flex items-center justify-center rounded border border-border-subtle bg-surface-overlay text-current font-mono leading-none",
              sizeClasses[size],
              widePad && "px-1.5",
            )}
          >
            {label}
          </kbd>
        );
      })}
      {accessible && spoken && <span className="sr-only">{spoken}</span>}
    </span>
  );
}
