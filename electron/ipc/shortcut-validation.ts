import type { GlobalShortcutAction } from "../types";

const MODIFIER_ORDER = [
  "CommandOrControl",
  "Control",
  "Alt",
  "Shift",
] as const;

type CanonicalModifier = (typeof MODIFIER_ORDER)[number];

const MODIFIER_ALIASES: Record<string, CanonicalModifier> = {
  commandorcontrol: "CommandOrControl",
  cmdorctrl: "CommandOrControl",
  command: "CommandOrControl",
  cmd: "CommandOrControl",
  control: "Control",
  ctrl: "Control",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
};

const NAMED_KEYS: Record<string, string> = {
  space: "Space",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  return: "Return",
  enter: "Return",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  plus: "Plus",
  minus: "-",
  equal: "=",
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

export type AcceleratorValidationResult =
  | { ok: true; accelerator: string }
  | { ok: false; error: string };

/**
 * Validate and canonicalize an Electron global shortcut accelerator string.
 *
 * Rules:
 * - Must be a 2-key or 3-key combination (1–2 modifiers + 1 non-modifier key).
 * - Modifiers: CommandOrControl, Control, Alt, Shift.
 * - Rejects bare single-character keys, modifier-only sequences, Escape, and >3 keys.
 */
export function validateAndNormalizeAccelerator(
  raw: string,
): AcceleratorValidationResult {
  if (typeof raw !== "string" || !raw.trim()) {
    return {
      ok: false,
      error: "Press a 2-key or 3-key combination with a modifier key.",
    };
  }

  const tokens = raw
    .split("+")
    .map((t) => t.trim())
    .filter(Boolean);

  if (tokens.length < 2 || tokens.length > 3) {
    return {
      ok: false,
      error:
        "Use a 2-key or 3-key combination with at least one modifier (Cmd/Ctrl, Alt, or Shift).",
    };
  }

  const modifiers = new Set<CanonicalModifier>();
  const nonModifiers: string[] = [];

  for (const token of tokens) {
    const lower = token.toLowerCase();
    const mod = MODIFIER_ALIASES[lower];
    if (mod) {
      if (modifiers.has(mod)) {
        return {
          ok: false,
          error: "Duplicate modifier key in shortcut combination.",
        };
      }
      modifiers.add(mod);
      continue;
    }

    if (lower === "escape" || lower === "esc") {
      return {
        ok: false,
        error: "Escape is reserved for canceling shortcut recording.",
      };
    }

    if (/^[a-z0-9]$/i.test(token)) {
      nonModifiers.push(token.toUpperCase());
      continue;
    }

    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(token)) {
      nonModifiers.push(token.toUpperCase());
      continue;
    }

    const named = NAMED_KEYS[lower];
    if (named) {
      nonModifiers.push(named);
      continue;
    }

    return {
      ok: false,
      error: `Unsupported shortcut key "${token}".`,
    };
  }

  if (modifiers.size === 0) {
    return {
      ok: false,
      error: "Include at least one modifier key (Cmd/Ctrl, Alt, or Shift).",
    };
  }

  if (nonModifiers.length !== 1) {
    return {
      ok: false,
      error: "Include exactly one non-modifier key in the combination.",
    };
  }

  const orderedModifiers = MODIFIER_ORDER.filter((m) => modifiers.has(m));
  if (orderedModifiers.length + 1 > 3) {
    return {
      ok: false,
      error: "Shortcuts can use at most 3 keys (up to 2 modifiers + 1 key).",
    };
  }

  return {
    ok: true,
    accelerator: [...orderedModifiers, nonModifiers[0]].join("+"),
  };
}

/**
 * Sanitize persisted overrides loaded from `window-state.json`.
 * Drops unknown actions, invalid accelerators, overrides identical to defaults,
 * and overrides that collide with another effective accelerator.
 */
export function sanitizeShortcutOverrides(
  rawOverrides: unknown,
  defaultAccelerators: ReadonlyMap<GlobalShortcutAction, string>,
): Partial<Record<GlobalShortcutAction, string>> {
  if (
    !rawOverrides ||
    typeof rawOverrides !== "object" ||
    Array.isArray(rawOverrides)
  ) {
    return {};
  }

  const result: Partial<Record<GlobalShortcutAction, string>> = {};
  const entries = Object.entries(rawOverrides as Record<string, unknown>);

  // First pass: validate syntax and known actions.
  for (const [key, value] of entries) {
    const action = key as GlobalShortcutAction;
    const defaultAcc = defaultAccelerators.get(action);
    if (!defaultAcc || typeof value !== "string") continue;

    const validated = validateAndNormalizeAccelerator(value);
    if (!validated.ok) continue;

    if (validated.accelerator === defaultAcc) continue;
    result[action] = validated.accelerator;
  }

  // Second pass: ensure no two effective bindings collide.
  const seen = new Set<string>();
  for (const [action, defaultAcc] of defaultAccelerators.entries()) {
    const override = result[action];
    const effective = override ?? defaultAcc;
    const norm = effective.toLowerCase();
    if (seen.has(norm)) {
      delete result[action];
    } else {
      seen.add(norm);
    }
  }

  return result;
}
