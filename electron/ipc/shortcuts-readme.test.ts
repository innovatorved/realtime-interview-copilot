import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "bun:test";
import { DEFAULT_SHORTCUT_SPECS } from "./shortcut-specs";

const MAC_KEY_TOKENS: Record<string, string> = {
  CommandOrControl: "⌘",
  CmdOrCtrl: "⌘",
  Command: "⌘",
  Cmd: "⌘",
  Control: "⌃",
  Ctrl: "⌃",
  Shift: "⇧",
  Alt: "⌥",
  Option: "⌥",
  Enter: "↵",
  Return: "↵",
  Backspace: "⌫",
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
};

const WIN_KEY_TOKENS: Record<string, string> = {
  CommandOrControl: "Ctrl",
  CmdOrCtrl: "Ctrl",
  Command: "Ctrl",
  Cmd: "Ctrl",
  Return: "Enter",
};

function toMacChord(accelerator: string): string {
  return accelerator
    .split("+")
    .map((part) => MAC_KEY_TOKENS[part] ?? part)
    .join("");
}

function toWindowsChord(accelerator: string): string {
  return accelerator
    .split("+")
    .map((part) => WIN_KEY_TOKENS[part] ?? part)
    .join("+");
}

function parseGlobalShortcutsTable(readme: string): Array<{
  action: string;
  macChords: string[];
  winChords: string[];
}> {
  const sectionStart = readme.indexOf("### Global Shortcuts");
  assert.notEqual(
    sectionStart,
    -1,
    "README.md must contain a '### Global Shortcuts' section",
  );
  const afterHeading = readme.slice(sectionStart);
  const nextHeadingOffset = afterHeading.slice(1).search(/\n## /);
  const section =
    nextHeadingOffset === -1
      ? afterHeading
      : afterHeading.slice(0, nextHeadingOffset + 1);

  const tableLines = section
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("|"));

  // Drop header row and separator row (| --- | --- | --- |)
  const dataLines = tableLines.slice(2);
  return dataLines.map((line) => {
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    assert.equal(cells.length, 3, `Expected 3 columns in row: ${line}`);
    const [action, macCell, winCell] = cells;
    return {
      action,
      macChords: macCell.split("·").map((s) => s.trim()),
      winChords: winCell.split("·").map((s) => s.trim()),
    };
  });
}

describe("README.md global shortcuts sync", () => {
  const readmePath = path.resolve(import.meta.dir, "..", "..", "README.md");
  const readme = fs.readFileSync(readmePath, "utf8");

  it("documents every default accelerator in SHORTCUT_SPECS with its macOS and Windows chord", () => {
    const rows = parseGlobalShortcutsTable(readme);
    const macChords = new Set(rows.flatMap((row) => row.macChords));
    const winChords = new Set(rows.flatMap((row) => row.winChords));

    for (const spec of DEFAULT_SHORTCUT_SPECS) {
      const expectedMac = toMacChord(spec.accelerator);
      const expectedWin = toWindowsChord(spec.accelerator);

      assert.ok(
        macChords.has(expectedMac),
        `README.md Global Shortcuts table is missing macOS chord "${expectedMac}" for "${spec.action}" (${spec.accelerator})`,
      );
      assert.ok(
        winChords.has(expectedWin),
        `README.md Global Shortcuts table is missing Windows chord "${expectedWin}" for "${spec.action}" (${spec.accelerator})`,
      );
    }

    assert.equal(
      macChords.size,
      DEFAULT_SHORTCUT_SPECS.length,
      `Expected ${DEFAULT_SHORTCUT_SPECS.length} macOS global shortcut chords in README.md, found ${macChords.size}`,
    );
    assert.equal(
      winChords.size,
      DEFAULT_SHORTCUT_SPECS.length,
      `Expected ${DEFAULT_SHORTCUT_SPECS.length} Windows global shortcut chords in README.md, found ${winChords.size}`,
    );
  });

  it("cites ⌘⇧S / Ctrl+Shift+S for One-Shot Call Summary instead of Enter", () => {
    const summaryLine = readme
      .split("\n")
      .find((line) => line.includes("One-Shot Call Summary"));
    assert.ok(
      summaryLine,
      "README.md must contain a 'One-Shot Call Summary' feature bullet",
    );
    assert.ok(
      summaryLine.includes("⌘⇧S") && summaryLine.includes("Ctrl+Shift+S"),
      `Expected One-Shot Call Summary to cite ⌘⇧S and Ctrl+Shift+S, got: ${summaryLine}`,
    );
    assert.ok(
      !summaryLine.includes("⌘⇧Enter") &&
        !summaryLine.includes("Ctrl+Shift+Enter"),
      `One-Shot Call Summary must not cite ⌘⇧Enter or Ctrl+Shift+Enter, got: ${summaryLine}`,
    );
  });

  it("describes clear-ask-screenshots as clearing queued screenshots without mentioning chat reset", () => {
    const spec = DEFAULT_SHORTCUT_SPECS.find(
      (item) => item.action === "clear-ask-screenshots",
    );
    assert.ok(
      spec,
      "DEFAULT_SHORTCUT_SPECS must contain clear-ask-screenshots",
    );
    assert.equal(spec.label, "Clear Screenshots");
    assert.equal(spec.accelerator, "CommandOrControl+Shift+Backspace");
    assert.match(spec.description, /queued screenshots/i);
    assert.doesNotMatch(spec.description, /reset/i);
  });
});
