import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { IN_APP_SHORTCUTS } from "../components/settings/ShortcutsSettingsSection";
import { formatAccessibleShortcut } from "../components/ui/Kbd";
import { DEFAULT_SHORTCUT_SPECS } from "../electron/ipc/shortcut-specs";
import {
  sanitizeShortcutOverrides,
  validateAndNormalizeAccelerator,
} from "../electron/ipc/shortcut-validation";
import type { GlobalShortcutAction } from "../electron/types";
import {
  acceleratorToKbdKeys,
  captureShortcutFromKeyEvent,
  DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS,
} from "./shortcut-recorder";

describe("captureShortcutFromKeyEvent", () => {
  it("treats bare Escape as cancel", () => {
    const res = captureShortcutFromKeyEvent(
      {
        key: "Escape",
        code: "Escape",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      },
      { isMac: true },
    );
    assert.deepEqual(res, { kind: "cancel" });
  });

  it("treats bare Enter as confirm", () => {
    const res = captureShortcutFromKeyEvent(
      {
        key: "Enter",
        code: "Enter",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      },
      { isMac: true },
    );
    assert.deepEqual(res, { kind: "confirm" });
  });

  it("rejects bare single-character keys without modifiers", () => {
    const res = captureShortcutFromKeyEvent(
      {
        key: "a",
        code: "KeyA",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      },
      { isMac: true },
    );
    assert.equal(res.kind, "invalid");
  });

  it("captures 3-key macOS Option+Command+1 using event.code even when event.key is ¡", () => {
    const res = captureShortcutFromKeyEvent(
      {
        key: "¡",
        code: "Digit1",
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
      },
      { isMac: true },
    );
    assert.deepEqual(res, {
      kind: "captured",
      accelerator: "CommandOrControl+Alt+1",
      displayKeys: ["Mod", "Alt", "1"],
    });
  });

  it("captures 2-key Windows/Linux Ctrl+K as CommandOrControl+K", () => {
    const res = captureShortcutFromKeyEvent(
      {
        key: "k",
        code: "KeyK",
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
      },
      { isMac: false },
    );
    assert.deepEqual(res, {
      kind: "captured",
      accelerator: "CommandOrControl+K",
      displayKeys: ["Mod", "K"],
    });
  });

  it("rejects 4-key combinations (3 modifiers + 1 key)", () => {
    const res = captureShortcutFromKeyEvent(
      {
        key: "g",
        code: "KeyG",
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: true,
      },
      { isMac: true },
    );
    assert.equal(res.kind, "invalid");
  });

  it("returns modifier-only preview while holding modifiers", () => {
    const res = captureShortcutFromKeyEvent(
      {
        key: "Shift",
        code: "ShiftLeft",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      },
      { isMac: true },
    );
    assert.deepEqual(res, {
      kind: "modifier-only",
      previewKeys: ["Mod", "Shift"],
    });
  });
});

describe("acceleratorToKbdKeys", () => {
  it("maps CommandOrControl and Control to Kbd tokens", () => {
    assert.deepEqual(acceleratorToKbdKeys("CommandOrControl+Shift+E"), [
      "Mod",
      "Shift",
      "E",
    ]);
    assert.deepEqual(acceleratorToKbdKeys("Control+Alt+Up"), [
      "Ctrl",
      "Alt",
      "↑",
    ]);
  });

  it("formats recorder display tokens and modifier-only previews into spoken shortcuts", () => {
    const macKeys = acceleratorToKbdKeys("CommandOrControl+Shift+E");
    assert.equal(
      formatAccessibleShortcut(macKeys, { isMac: true }),
      "Command + Shift + E",
    );
    assert.equal(
      formatAccessibleShortcut(macKeys, { isMac: false }),
      "Control + Shift + E",
    );

    const arrowKeys = acceleratorToKbdKeys("Control+Alt+Up");
    assert.equal(
      formatAccessibleShortcut(arrowKeys, { isMac: true }),
      "Control + Option + Up Arrow",
    );
    assert.equal(
      formatAccessibleShortcut(arrowKeys, { isMac: false }),
      "Control + Alt + Up Arrow",
    );

    const preview = captureShortcutFromKeyEvent(
      {
        key: "Shift",
        code: "ShiftLeft",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      },
      { isMac: true },
    );
    assert.equal(preview.kind, "modifier-only");
    assert.equal(
      formatAccessibleShortcut([...preview.previewKeys, "…"], { isMac: true }),
      "Command + Shift",
    );
  });
});

describe("validateAndNormalizeAccelerator", () => {
  it("canonicalizes modifier order and key casing", () => {
    const res = validateAndNormalizeAccelerator("shift+cmdorctrl+g");
    assert.deepEqual(res, {
      ok: true,
      accelerator: "CommandOrControl+Shift+G",
    });
  });

  it("accepts 2-key combinations with one modifier", () => {
    const res = validateAndNormalizeAccelerator("Alt+F4");
    assert.deepEqual(res, {
      ok: true,
      accelerator: "Alt+F4",
    });
  });

  it("rejects bare keys, Escape, and 4-key combos", () => {
    assert.equal(validateAndNormalizeAccelerator("G").ok, false);
    assert.equal(
      validateAndNormalizeAccelerator("CommandOrControl+Escape").ok,
      false,
    );
    assert.equal(
      validateAndNormalizeAccelerator("CommandOrControl+Alt+Shift+G").ok,
      false,
    );
    assert.equal(
      validateAndNormalizeAccelerator("CommandOrControl+Shift").ok,
      false,
    );
  });
});

describe("sanitizeShortcutOverrides", () => {
  const defaults = new Map<GlobalShortcutAction, string>([
    ["generate-answer", "CommandOrControl+Shift+G"],
    ["capture-and-ask", "CommandOrControl+Shift+1"],
    ["toggle-stealth", "CommandOrControl+Shift+E"],
  ]);

  it("keeps valid non-default overrides and drops invalid/duplicate/default ones", () => {
    const sanitized = sanitizeShortcutOverrides(
      {
        "capture-and-ask": "CommandOrControl+Alt+1",
        "toggle-stealth": "CommandOrControl+Shift+E", // same as default -> dropped
        "generate-answer": "X", // invalid -> dropped
        "unknown-action": "Alt+K", // unknown -> dropped
      },
      defaults,
    );
    assert.deepEqual(sanitized, {
      "capture-and-ask": "CommandOrControl+Alt+1",
    });
  });

  it("drops colliding overrides across actions", () => {
    const sanitized = sanitizeShortcutOverrides(
      {
        "generate-answer": "CommandOrControl+Alt+1",
        "capture-and-ask": "CommandOrControl+Alt+1",
      },
      defaults,
    );
    assert.deepEqual(sanitized, {
      "generate-answer": "CommandOrControl+Alt+1",
    });
  });
});

function normalizeComboToChord(tokens: string[]): string {
  const translated = tokens.map((token) => {
    if (token === "Mod") return "CommandOrControl";
    if (token === "Ctrl") return "Control";
    if (token === "↵") return "Return";
    if (token === "Esc") return "Escape";
    return token;
  });
  const validated = validateAndNormalizeAccelerator(translated.join("+"));
  if (validated.ok) {
    return validated.accelerator.toLowerCase();
  }
  return translated.join("+").toLowerCase();
}

describe("DEFAULT_SHORTCUT_SPECS and IN_APP_SHORTCUTS collision-freedom", () => {
  it("validates every default global shortcut and keeps DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS in sync", () => {
    assert.equal(
      Object.keys(DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS).length,
      DEFAULT_SHORTCUT_SPECS.length,
    );

    for (const spec of DEFAULT_SHORTCUT_SPECS) {
      const validated = validateAndNormalizeAccelerator(spec.accelerator);
      assert.equal(
        validated.ok,
        true,
        `Default accelerator for "${spec.action}" (${spec.accelerator}) must be valid`,
      );
      assert.equal(
        DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS[spec.action],
        spec.accelerator,
        `Renderer default for "${spec.action}" must match DEFAULT_SHORTCUT_SPECS`,
      );
    }

    assert.equal(
      DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS["toggle-system-audio"],
      "Alt+Shift+S",
    );
    assert.equal(
      DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS["toggle-mic-audio"],
      "Alt+Shift+M",
    );
    assert.equal(
      DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS["generate-summary"],
      "CommandOrControl+Shift+S",
    );
    assert.equal(
      DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS["toggle-ask-mic"],
      "CommandOrControl+Shift+M",
    );
    assert.equal(
      DEFAULT_GLOBAL_SHORTCUT_ACCELERATORS["solve-ask"],
      "CommandOrControl+Shift+Enter",
    );
  });

  it("has zero duplicate chords within DEFAULT_SHORTCUT_SPECS and zero collisions with IN_APP_SHORTCUTS", () => {
    const globalChords = new Map<string, string>();
    for (const spec of DEFAULT_SHORTCUT_SPECS) {
      const validated = validateAndNormalizeAccelerator(spec.accelerator);
      assert.equal(validated.ok, true);
      if (!validated.ok) continue;
      const chord = validated.accelerator.toLowerCase();
      assert.equal(
        globalChords.has(chord),
        false,
        `Duplicate global shortcut chord "${spec.accelerator}" between "${globalChords.get(chord)}" and "${spec.action}"`,
      );
      globalChords.set(chord, spec.action);
    }

    for (const item of IN_APP_SHORTCUTS) {
      for (const combo of item.combos) {
        const chord = normalizeComboToChord(combo);
        assert.equal(
          globalChords.has(chord),
          false,
          `In-app shortcut "${item.id}" (${combo.join("+")}) collides with global shortcut "${globalChords.get(chord)}"`,
        );
      }
    }
  });
});
