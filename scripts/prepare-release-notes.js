#!/usr/bin/env node

"use strict";

// Extracts curated release notes for a given tag from CHANGELOG.md.
// Falls back to categorizing git commits since the previous tag when no
// matching changelog section exists. Always exits 0 on missing entries or
// missing git history so tag publishes are never blocked.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const CATEGORY_ORDER = [
  "Security",
  "New Features",
  "Bug Fixes",
  "Performance",
  "Accessibility",
  "Documentation",
  "Maintenance",
  "Other Changes",
];

const TYPE_TO_CATEGORY = {
  sec: "Security",
  security: "Security",
  feat: "New Features",
  feature: "New Features",
  fix: "Bug Fixes",
  bugfix: "Bug Fixes",
  perf: "Performance",
  a11y: "Accessibility",
  docs: "Documentation",
  doc: "Documentation",
  chore: "Maintenance",
  ci: "Maintenance",
  build: "Maintenance",
  refactor: "Maintenance",
  style: "Maintenance",
  test: "Maintenance",
};

/**
 * Normalize a version tag to its bare semver form (without leading v/V).
 * @param {string} tag
 * @returns {string}
 */
function normalizeVersion(tag) {
  return String(tag || "")
    .trim()
    .replace(/^[vV]/, "");
}

/**
 * Extract the Markdown body for `tag` from a Keep a Changelog file.
 * Matches headings such as:
 *   ## [v0.30.0]
 *   ## [0.30.0] - 2026-12-26
 *   ## v0.30.0-beta.1
 *   ## [0.30.0-rc.1] - 2026-12-26
 *
 * Returns null if no matching non-empty section is found.
 *
 * @param {string} changelogContent
 * @param {string} tag
 * @returns {string | null}
 */
function extractChangelogSection(changelogContent, tag) {
  const targetVersion = normalizeVersion(tag);
  if (!targetVersion || !changelogContent) {
    return null;
  }

  const lines = changelogContent.replace(/\r\n/g, "\n").split("\n");
  const headingRegex = /^##\s+\[?([vV]?[^\s\]]+)\]?(?:\s+-\s+.*|\s*)$/;
  const refLinkRegex = /^\[[^\]]+\]:\s+\S+/;

  let capturing = false;
  const collected = [];

  for (const line of lines) {
    const match = line.match(headingRegex);
    if (match) {
      if (capturing) {
        break;
      }
      const headingVersion = normalizeVersion(match[1]);
      if (headingVersion === targetVersion) {
        capturing = true;
      }
      continue;
    }

    if (capturing) {
      if (refLinkRegex.test(line)) {
        break;
      }
      collected.push(line);
    }
  }

  if (!capturing) {
    return null;
  }

  const body = collected.join("\n").trim();
  return body.length > 0 ? body : null;
}

/**
 * Parse a single commit subject into a user-facing category and formatted line.
 * @param {{ hash?: string, subject: string }} commit
 * @returns {{ category: string, entry: string }}
 */
function classifyCommit(commit) {
  const subject = String(commit.subject || "").trim();
  const shortHash = commit.hash ? String(commit.hash).slice(0, 7) : "";
  const suffix = shortHash ? ` (\`${shortHash}\`)` : "";

  const conventional = subject.match(
    /^([a-zA-Z0-9]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/,
  );

  if (conventional) {
    const rawType = conventional[1].toLowerCase();
    const scope = conventional[2] ? conventional[2].trim() : "";
    const description = conventional[4].trim();
    const category = TYPE_TO_CATEGORY[rawType] || "Other Changes";
    const formatted = scope
      ? `**${scope}**: ${description}${suffix}`
      : `${description}${suffix}`;
    return { category, entry: formatted };
  }

  return {
    category: "Other Changes",
    entry: `${subject}${suffix}`,
  };
}

/**
 * Synthesize categorized Markdown notes from a list of commits.
 * @param {Array<{ hash?: string, subject: string }>} commits
 * @param {{ tag: string, previousTag?: string | null }} options
 * @returns {string}
 */
function synthesizeNotesFromCommits(commits, options) {
  const tag = options.tag || "unreleased";
  const previousTag = options.previousTag || null;

  const grouped = new Map();
  for (const category of CATEGORY_ORDER) {
    grouped.set(category, []);
  }

  for (const commit of commits || []) {
    if (!commit || !commit.subject || !commit.subject.trim()) {
      continue;
    }
    const { category, entry } = classifyCommit(commit);
    grouped.get(category).push(`- ${entry}`);
  }

  const sections = [];
  for (const category of CATEGORY_ORDER) {
    const entries = grouped.get(category);
    if (entries.length > 0) {
      sections.push(`### ${category}\n\n${entries.join("\n")}`);
    }
  }

  if (sections.length === 0) {
    return previousTag
      ? `Maintenance release \`${tag}\` (no new commits recorded since \`${previousTag}\`).`
      : `Release \`${tag}\`.`;
  }

  const intro = previousTag
    ? `Changes since \`${previousTag}\`:`
    : `Changes included in \`${tag}\`:`;

  return `${intro}\n\n${sections.join("\n\n")}`;
}

/**
 * Run a git command safely, returning null on failure.
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string | null}
 */
function runGit(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Resolve the previous reachable tag and commits for fallback note generation.
 * @param {string} tag
 * @param {string} cwd
 * @returns {{ previousTag: string | null, commits: Array<{ hash: string, subject: string }> }}
 */
function collectGitCommits(tag, cwd) {
  const tagRef = runGit(
    ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`],
    cwd,
  );
  const rangeEnd = tagRef ? tag : "HEAD";

  let previousTag = null;
  if (tagRef) {
    previousTag = runGit(["describe", "--tags", "--abbrev=0", `${tag}^`], cwd);
  } else {
    previousTag = runGit(["describe", "--tags", "--abbrev=0", "HEAD"], cwd);
  }

  const range = previousTag ? `${previousTag}..${rangeEnd}` : rangeEnd;

  let rawLog = runGit(["log", "--no-merges", "--format=%H%x1f%s", range], cwd);

  // If all commits in the range were merges (or range returned empty), try without --no-merges.
  if (!rawLog) {
    rawLog = runGit(["log", "--format=%H%x1f%s", "-n", "50", range], cwd);
  }

  if (!rawLog) {
    return { previousTag, commits: [] };
  }

  const commits = rawLog
    .split("\n")
    .map((line) => {
      const [hash, ...rest] = line.split("\x1f");
      return {
        hash: (hash || "").trim(),
        subject: rest.join("\x1f").trim(),
      };
    })
    .filter((item) => item.subject.length > 0);

  return { previousTag, commits };
}

/**
 * Generate release notes for a tag using CHANGELOG.md with git commit fallback.
 * @param {{ tag: string, changelogPath?: string, cwd?: string }} options
 * @returns {{ notes: string, source: "changelog" | "commits", previousTag: string | null }}
 */
function prepareReleaseNotes(options) {
  const cwd = options.cwd || process.cwd();
  const tag = String(options.tag || "").trim();
  const changelogPath = options.changelogPath || path.join(cwd, "CHANGELOG.md");

  if (fs.existsSync(changelogPath)) {
    try {
      const content = fs.readFileSync(changelogPath, "utf8");
      const extracted = extractChangelogSection(content, tag);
      if (extracted) {
        return { notes: extracted, source: "changelog", previousTag: null };
      }
    } catch (err) {
      console.error(
        `Warning: could not read ${changelogPath}: ${err.message}. Falling back to git commits.`,
      );
    }
  }

  const { previousTag, commits } = collectGitCommits(tag, cwd);
  const notes = synthesizeNotesFromCommits(commits, { tag, previousTag });
  return { notes, source: "commits", previousTag };
}

function parseCliArgs(argv) {
  const args = {
    tag: "",
    changelog: "",
    output: "",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--tag" && i + 1 < argv.length) {
      args.tag = argv[++i];
    } else if (token.startsWith("--tag=")) {
      args.tag = token.slice("--tag=".length);
    } else if (token === "--changelog" && i + 1 < argv.length) {
      args.changelog = argv[++i];
    } else if (token.startsWith("--changelog=")) {
      args.changelog = token.slice("--changelog=".length);
    } else if (token === "--output" && i + 1 < argv.length) {
      args.output = argv[++i];
    } else if (token.startsWith("--output=")) {
      args.output = token.slice("--output=".length);
    } else if (!token.startsWith("-") && !args.tag) {
      args.tag = token;
    }
  }

  if (!args.tag) {
    args.tag = (
      process.env.RELEASE_TAG ||
      process.env.GITHUB_REF_NAME ||
      ""
    ).trim();
  }

  return args;
}

function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const tag = cli.tag || "unreleased";
  const cwd = process.cwd();
  const changelogPath = cli.changelog
    ? path.resolve(cwd, cli.changelog)
    : path.join(cwd, "CHANGELOG.md");

  const result = prepareReleaseNotes({ tag, changelogPath, cwd });
  const outputText = `${result.notes.trim()}\n`;

  if (cli.output) {
    const outPath = path.resolve(cwd, cli.output);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, outputText, "utf8");
    const detail =
      result.source === "changelog"
        ? `extracted from ${path.basename(changelogPath)}`
        : `synthesized from git commits${result.previousTag ? ` since ${result.previousTag}` : ""}`;
    console.log(`Prepared release notes for ${tag} (${detail}) -> ${outPath}`);
  } else {
    process.stdout.write(outputText);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  normalizeVersion,
  extractChangelogSection,
  classifyCommit,
  synthesizeNotesFromCommits,
  collectGitCommits,
  prepareReleaseNotes,
};
