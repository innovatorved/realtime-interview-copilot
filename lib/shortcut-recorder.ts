import type { GlobalShortcutAction } from "@/electron";

export const DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS: Readonly<
  Record<GlobalShortcutAction, string>
> = {
  "generate-answer": "CommandOrControl+Shift+G",
  "generate-summary": "CommandOrControl+Shift+S",
  "capture-and-ask": "CommandOrControl+Shift+1",
  "solve-ask": "CommandOrControl+Shift+Enter",
  "clear-ask-screenshots": "CommandOrControl+Shift+Backspace",
  "toggle-ask-mic": "CommandOrControl+Shift+M",
  "toggle-transcription": "CommandOrControl+Shift+L",
  "toggle-system-audio": "Alt+Shift+S",
  "toggle-mic-audio": "Alt+Shift+M",
  "toggle-read-aloud": "CommandOrControl+Shift+K",
  "toggle-visibility": "CommandOrControl+Shift+H",
  "toggle-stealth": "CommandOrControl+Shift+E",
  "scroll-up": "CommandOrControl+Shift+U",
  "scroll-down": "CommandOrControl+Shift+D",
  "move-window-up": "CommandOrControl+Shift+Up",
  "move-window-down": "CommandOrControl+Shift+Down",
  "move-window-left": "CommandOrControl+Shift+Left",
  "move-window-right": "CommandOrControl+Shift+Right",
};

export interface KeyCaptureEventLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type KeyCaptureResult =
  | { kind: "cancel" }
  | { kind: "confirm" }
  | { kind: "modifier-only"; previewKeys: string[] }
  | { kind: "captured"; accelerator: string; displayKeys: string[] }
  | { kind: "invalid"; error: string };

const MODIFIER_KEYS = new Set([
  "Meta",
  "Control",
  "Alt",
  "Shift",
  "OS",
  "AltGraph",
]);

const CODE_TO_ACCELERATOR_KEY: Record<string, string> = {
  Space: "Space",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Enter: "Return",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
};

const KEY_TO_ACCELERATOR_KEY: Record<string, string> = {
  " ": "Space",
  Spacebar: "Space",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Enter: "Return",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  "-": "-",
  "=": "=",
  "[": "[",
  "]": "]",
  "\\": "\\",
  ";": ";",
  "'": "'",
  ",": ",",
  ".": ".",
  "/": "/",
  "`": "`",
};

function resolveNonModifierKey(event: KeyCaptureEventLike): string | null {
  const code = event.code ?? "";
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) {
    return code;
  }
  if (code && CODE_TO_ACCELERATOR_KEY[code]) {
    return CODE_TO_ACCELERATOR_KEY[code];
  }

  const key = event.key;
  if (/^[a-z0-9]$/i.test(key)) {
    return key.toUpperCase();
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) {
    return key.toUpperCase();
  }
  if (KEY_TO_ACCELERATOR_KEY[key]) {
    return KEY_TO_ACCELERATOR_KEY[key];
  }
  return null;
}

/**
 * Convert an Electron accelerator string (e.g. `CommandOrControl+Shift+G`)
 * into `<Kbd>` display tokens (e.g. `["Mod", "Shift", "G"]`).
 */
export function acceleratorToKbdKeys(accelerator: string): string[] {
  return accelerator.split("+").map((part) => {
    if (part === "CommandOrControl") return "Mod";
    if (part === "Control") return "Ctrl";
    if (part === "Return") return "↵";
    if (part === "Up") return "↑";
    if (part === "Down") return "↓";
    if (part === "Left") return "←";
    if (part === "Right") return "→";
    return part;
  });
}

/**
 * Interpret a keydown event during inline global shortcut recording.
 *
 * - `Escape` cancels recording.
 * - Bare `Enter` (no modifiers) confirms a previously captured shortcut.
 * - Modifier-only keypresses return a live preview of held modifiers.
 * - Valid 2-key or 3-key combinations (1–2 modifiers + 1 non-modifier key)
 *   return an Electron accelerator string and `<Kbd>` display tokens.
 * - Bare keys or >3-key combinations return a user-facing validation error.
 */
export function captureShortcutFromKeyEvent(
  event: KeyCaptureEventLike,
  options: { isMac: boolean },
): KeyCaptureResult {
  const { isMac } = options;
  const hasAnyModifier =
    event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;

  if (event.key === "Escape" && !hasAnyModifier) {
    return { kind: "cancel" };
  }

  if (event.key === "Escape" && hasAnyModifier) {
    return {
      kind: "invalid",
      error: "Escape is reserved for canceling shortcut recording.",
    };
  }

  if (event.key === "Enter" && !hasAnyModifier) {
    return { kind: "confirm" };
  }

  const modifiers: string[] = [];
  if (isMac) {
    if (event.metaKey) modifiers.push("CommandOrControl");
    if (event.ctrlKey) modifiers.push("Control");
    if (event.altKey) modifiers.push("Alt");
    if (event.shiftKey) modifiers.push("Shift");
  } else {
    if (event.ctrlKey) modifiers.push("CommandOrControl");
    if (event.altKey) modifiers.push("Alt");
    if (event.shiftKey) modifiers.push("Shift");
    if (event.metaKey && modifiers.length === 0) {
      return {
        kind: "invalid",
        error: "Use Ctrl, Alt, or Shift instead of the Windows/Super key.",
      };
    }
  }

  if (MODIFIER_KEYS.has(event.key)) {
    return {
      kind: "modifier-only",
      previewKeys: modifiers.map((m) =>
        m === "CommandOrControl" ? "Mod" : m === "Control" ? "Ctrl" : m,
      ),
    };
  }

  if (modifiers.length === 0) {
    return {
      kind: "invalid",
      error: "Include at least one modifier key (Cmd/Ctrl, Alt, or Shift).",
    };
  }

  if (modifiers.length > 2) {
    return {
      kind: "invalid",
      error: "Use a 2-key or 3-key combination (up to 2 modifiers + 1 key).",
    };
  }

  const nonModifier = resolveNonModifierKey(event);
  if (!nonModifier) {
    return {
      kind: "invalid",
      error: "Unsupported key. Press a letter, number, function, or arrow key.",
    };
  }

  const accelerator = [...modifiers, nonModifier].join("+");
  return {
    kind: "captured",
    accelerator,
    displayKeys: acceleratorToKbdKeys(accelerator),
  };
}
