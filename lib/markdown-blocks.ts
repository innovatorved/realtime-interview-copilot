const BLANK_LINE_RE = /^[ \t]*$/;
const FENCE_OPEN_RE = /^([ ]{0,3})(`{3,}|~{3,})(.*)$/;
const INDENTED_FENCE_OPEN_RE = /^([ ]*)(`{3,}|~{3,})(.*)$/;
const LIST_ITEM_RE = /^[ ]{0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/;
const INDENTED_CONTINUATION_RE = /^(?:[ ]{2,}|\t)/;
const REF_DEF_RE =
  /^[ ]{0,3}\[[^\]]+\]:(?:[ \t]*$|[ \t]*(?:<[^>\n]*>|\S+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$)/;
const FOOTNOTE_DEF_RE = /^[ ]{0,3}\[\^[^\]\s]+\]:/;
const FOOTNOTE_REF_RE = /\[\^[^\]\s]+\]/;

interface FenceState {
  char: "`" | "~";
  length: number;
}

function matchFenceOpen(
  line: string,
  allowIndented: boolean,
): FenceState | null {
  const match = (allowIndented ? INDENTED_FENCE_OPEN_RE : FENCE_OPEN_RE).exec(
    line,
  );
  if (!match) return null;

  const fence = match[2];
  const info = match[3];
  const char = fence[0] as "`" | "~";

  // CommonMark: backtick fence info strings cannot contain backtick characters.
  if (char === "`" && info.includes("`")) {
    return null;
  }

  return { char, length: fence.length };
}

function isFenceClose(
  line: string,
  fence: FenceState,
  allowIndented: boolean,
): boolean {
  const trimmedLeading = allowIndented
    ? line.replace(/^[ ]*/, "")
    : line.replace(/^[ ]{0,3}/, "");

  if (trimmedLeading.length < fence.length) return false;

  let count = 0;
  while (
    count < trimmedLeading.length &&
    trimmedLeading[count] === fence.char
  ) {
    count++;
  }

  if (count < fence.length) return false;

  // Remaining characters on the closing fence line must only be spaces or tabs.
  for (let i = count; i < trimmedLeading.length; i++) {
    const ch = trimmedLeading[i];
    if (ch !== " " && ch !== "\t") return false;
  }

  return true;
}

/**
 * Splits a Markdown document into independent top-level blocks separated by
 * blank lines outside fenced code blocks.
 *
 * - Keeps blank lines inside backtick/tilde fenced code blocks (including
 *   unclosed fences during streaming) in a single block.
 * - Keeps consecutive loose list items and indented continuations together so
 *   list numbering and spacing stay intact.
 * - Falls back to `[markdown]` when reference-style link definitions or GFM
 *   footnote syntax appear outside code fences so cross-block definitions
 *   resolve accurately.
 * - Returns `[]` for empty or whitespace-only inputs.
 */
export function splitMarkdownBlocks(markdown: string): string[] {
  if (!markdown || !markdown.trim()) {
    return [];
  }

  const normalized = markdown.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  const blocks: string[] = [];
  let currentLines: string[] = [];
  let pendingBlankLines: string[] = [];
  let inFence: FenceState | null = null;
  let currentBlockInList = false;

  for (const line of lines) {
    if (inFence) {
      currentLines.push(line);
      if (isFenceClose(line, inFence, currentBlockInList)) {
        inFence = null;
      }
      continue;
    }

    if (BLANK_LINE_RE.test(line)) {
      if (currentLines.length > 0) {
        pendingBlankLines.push(line);
      }
      continue;
    }

    if (
      REF_DEF_RE.test(line) ||
      FOOTNOTE_DEF_RE.test(line) ||
      FOOTNOTE_REF_RE.test(line)
    ) {
      return [markdown];
    }

    if (pendingBlankLines.length > 0) {
      const continuesList =
        currentBlockInList &&
        (LIST_ITEM_RE.test(line) || INDENTED_CONTINUATION_RE.test(line));

      if (continuesList) {
        currentLines.push(...pendingBlankLines);
        pendingBlankLines = [];
      } else {
        blocks.push(currentLines.join("\n"));
        currentLines = [];
        pendingBlankLines = [];
        currentBlockInList = false;
      }
    }

    const openedFence = matchFenceOpen(line, currentBlockInList);
    if (openedFence) {
      inFence = openedFence;
    } else if (LIST_ITEM_RE.test(line)) {
      currentBlockInList = true;
    }

    currentLines.push(line);
  }

  if (currentLines.length > 0) {
    blocks.push(currentLines.join("\n"));
  }

  return blocks;
}
