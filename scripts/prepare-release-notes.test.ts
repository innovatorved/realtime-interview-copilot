import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const releaseNotes = require("./prepare-release-notes.js") as {
  normalizeVersion: (tag: string) => string;
  extractChangelogSection: (
    changelogContent: string,
    tag: string,
  ) => string | null;
  classifyCommit: (commit: { hash?: string; subject: string }) => {
    category: string;
    entry: string;
  };
  synthesizeNotesFromCommits: (
    commits: Array<{ hash?: string; subject: string }>,
    options: { tag: string; previousTag?: string | null },
  ) => string;
  prepareReleaseNotes: (options: {
    tag: string;
    changelogPath?: string;
    cwd?: string;
  }) => {
    notes: string;
    source: "changelog" | "commits";
    previousTag: string | null;
  };
};

const REPO_ROOT = path.resolve(__dirname, "..");

describe("prepare-release-notes", () => {
  describe("extractChangelogSection", () => {
    const sampleChangelog = `# Changelog

## [Unreleased]

- Pending item

## [v0.30.0]

### New Features

- Feature A

### Security

- Added SHA256SUMS.txt

## [0.29.0] - 2026-12-19

### New Features

- Multi-provider AI switching

## [v0.29.0-rc.1] - 2026-12-18

### Bug Fixes

- Pre-release fix

[Unreleased]: https://example.com/compare/v0.30.0...HEAD
[v0.30.0]: https://example.com/compare/v0.29.0...v0.30.0
[0.29.0]: https://example.com/compare/v0.28.1...v0.29.0
`;

    it("extracts a v-prefixed heading for both v-prefixed and bare tags", () => {
      const withV = releaseNotes.extractChangelogSection(
        sampleChangelog,
        "v0.30.0",
      );
      const withoutV = releaseNotes.extractChangelogSection(
        sampleChangelog,
        "0.30.0",
      );

      assert.equal(withV, withoutV);
      assert.ok(withV?.includes("### New Features"));
      assert.ok(withV?.includes("Added SHA256SUMS.txt"));
      assert.ok(!withV?.includes("Multi-provider AI switching"));
      assert.ok(!withV?.includes("Pending item"));
    });

    it("extracts a bare semver heading with a date when queried with a v-prefixed tag", () => {
      const section = releaseNotes.extractChangelogSection(
        sampleChangelog,
        "v0.29.0",
      );

      assert.ok(section?.includes("Multi-provider AI switching"));
      assert.ok(!section?.includes("Feature A"));
      assert.ok(!section?.includes("Pre-release fix"));
    });

    it("extracts prerelease tags and stops before bottom reference links", () => {
      const section = releaseNotes.extractChangelogSection(
        sampleChangelog,
        "v0.29.0-rc.1",
      );

      assert.ok(section?.includes("Pre-release fix"));
      assert.ok(!section?.includes("[Unreleased]:"));
      assert.ok(!section?.includes("[v0.30.0]:"));
    });

    it("returns null when the requested tag is not listed", () => {
      const section = releaseNotes.extractChangelogSection(
        sampleChangelog,
        "v0.30.1",
      );
      assert.equal(section, null);
    });
  });

  describe("synthesizeNotesFromCommits", () => {
    it("categorizes conventional commits and preserves non-conventional entries", () => {
      const notes = releaseNotes.synthesizeNotesFromCommits(
        [
          { hash: "1111111aaaa", subject: "feat(shortcuts): add key recorder" },
          { hash: "2222222bbbb", subject: "fix: prevent STT retry loop" },
          { hash: "3333333cccc", subject: "perf(electron): use one-way IPC" },
          { hash: "4444444dddd", subject: "docs: document verification steps" },
          { hash: "5555555eeee", subject: "chore(ci): pin GitHub Actions" },
          { hash: "6666666ffff", subject: "security: bind SSO state cookies" },
          { hash: "77777770000", subject: "Update overlay spacing" },
        ],
        { tag: "v0.30.1", previousTag: "v0.30.0" },
      );

      assert.ok(notes.includes("Changes since `v0.30.0`:"));
      assert.ok(notes.includes("### Security"));
      assert.ok(notes.includes("- bind SSO state cookies (`6666666`)"));
      assert.ok(notes.includes("### New Features"));
      assert.ok(
        notes.includes("- **shortcuts**: add key recorder (`1111111`)"),
      );
      assert.ok(notes.includes("### Bug Fixes"));
      assert.ok(notes.includes("- prevent STT retry loop (`2222222`)"));
      assert.ok(notes.includes("### Performance"));
      assert.ok(notes.includes("- **electron**: use one-way IPC (`3333333`)"));
      assert.ok(notes.includes("### Documentation"));
      assert.ok(notes.includes("- document verification steps (`4444444`)"));
      assert.ok(notes.includes("### Maintenance"));
      assert.ok(notes.includes("- **ci**: pin GitHub Actions (`5555555`)"));
      assert.ok(notes.includes("### Other Changes"));
      assert.ok(notes.includes("- Update overlay spacing (`7777777`)"));
    });

    it("handles empty commit lists without failing", () => {
      const withPrev = releaseNotes.synthesizeNotesFromCommits([], {
        tag: "v0.30.1",
        previousTag: "v0.30.0",
      });
      assert.ok(withPrev.includes("v0.30.1"));
      assert.ok(withPrev.includes("v0.30.0"));

      const withoutPrev = releaseNotes.synthesizeNotesFromCommits([], {
        tag: "v0.1.0",
        previousTag: null,
      });
      assert.ok(withoutPrev.includes("v0.1.0"));
    });
  });

  describe("CLI & repository integration", () => {
    it("extracts only the v0.30.0 section from the repository CHANGELOG.md", () => {
      const output = execFileSync(
        process.execPath,
        [path.join(__dirname, "prepare-release-notes.js"), "--tag", "v0.30.0"],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );

      assert.ok(output.includes("### New Features"));
      assert.ok(output.includes("SHA256SUMS.txt"));
      assert.ok(!output.includes("Multi-Provider AI Switching"));
      assert.ok(!output.includes("[Unreleased]:"));
    });

    it("falls back to categorized commit notes for an unlisted tag without exiting non-zero", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-notes-"));
      const outPath = path.join(tmpDir, "notes.md");

      try {
        execFileSync(
          process.execPath,
          [
            path.join(__dirname, "prepare-release-notes.js"),
            "--tag",
            "v0.30.1",
            "--output",
            outPath,
          ],
          { cwd: REPO_ROOT, encoding: "utf8" },
        );

        const written = fs.readFileSync(outPath, "utf8");
        assert.ok(written.trim().length > 0);
        assert.ok(written.includes("### "));
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
