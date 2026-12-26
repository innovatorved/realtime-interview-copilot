/** Token-budgeted truncation for interview context (notes + resume + JD). */

import { JD_MARKER, RESUME_MARKER } from "@/lib/prompt-context";
import { loadTokenizer, type TokenizerEncode } from "@/lib/tokenizer";

function countTokensSafe(
  text: string,
  encode: TokenizerEncode | null,
): number {
  if (!text) return 0;
  if (!encode) return Math.ceil(text.length / 4);
  try {
    return encode(text).length;
  } catch {
    return Math.ceil(text.length / 4);
  }
}

const TRUNCATION_SUFFIX = "\n[…truncated to fit token budget]";
let cachedBpeTruncationSuffixTokens: number | null = null;

function getTruncationSuffixTokens(encode: TokenizerEncode | null): number {
  if (encode) {
    if (cachedBpeTruncationSuffixTokens === null) {
      cachedBpeTruncationSuffixTokens = countTokensSafe(
        TRUNCATION_SUFFIX,
        encode,
      );
    }
    return cachedBpeTruncationSuffixTokens;
  }
  return Math.ceil(TRUNCATION_SUFFIX.length / 4);
}

function clipSingleBlock(
  text: string,
  maxTokens: number,
  encode: TokenizerEncode | null,
): string {
  const clean = text.trim();
  if (!clean || maxTokens <= 0) return "";
  if (!encode) {
    const charCap = Math.max(1, maxTokens * 4);
    return clean.length <= charCap
      ? clean
      : `${clean.slice(0, charCap).trimEnd()}\n[…truncated]`;
  }
  try {
    const tokens = encode(clean);
    if (tokens.length <= maxTokens) return clean;
    const suffixTokens = getTruncationSuffixTokens(encode);
    const includeSuffix = maxTokens > suffixTokens + 4;
    const contentBudget = includeSuffix
      ? maxTokens - suffixTokens
      : maxTokens;
    const ratio = contentBudget / tokens.length;
    let charCap = Math.max(1, Math.floor(clean.length * ratio * 0.92));
    for (let i = 0; i < 6; i++) {
      const slice = clean.slice(0, charCap).trimEnd();
      const count = encode(slice).length;
      if (count <= contentBudget) {
        return includeSuffix ? `${slice}${TRUNCATION_SUFFIX}` : slice;
      }
      charCap = Math.max(
        1,
        Math.floor(((charCap * contentBudget) / Math.max(1, count)) * 0.9),
      );
    }
    const fallback = clean.slice(0, charCap).trimEnd();
    return includeSuffix ? `${fallback}${TRUNCATION_SUFFIX}` : fallback;
  } catch {
    const charCap = Math.max(1, maxTokens * 4);
    return clean.length <= charCap
      ? clean
      : `${clean.slice(0, charCap).trimEnd()}\n[…truncated]`;
  }
}

interface ContextSection {
  header: string;
  body: string;
  weight: number;
}

function findAnchoredMarker(text: string, marker: string): number {
  let pos = 0;
  while (pos < text.length) {
    const idx = text.indexOf(marker, pos);
    if (idx === -1) return -1;
    const atLineStart = idx === 0 || text[idx - 1] === "\n";
    const afterIdx = idx + marker.length;
    const atLineEnd =
      afterIdx === text.length ||
      text[afterIdx] === "\n" ||
      text[afterIdx] === "\r";
    if (atLineStart && atLineEnd) return idx;
    pos = idx + marker.length;
  }
  return -1;
}

function splitContextSections(clean: string): ContextSection[] | null {
  const resumeIdx = findAnchoredMarker(clean, RESUME_MARKER);
  const jdIdx = findAnchoredMarker(clean, JD_MARKER);
  if (resumeIdx === -1 && jdIdx === -1) return null;

  const markers: Array<{ idx: number; marker: string; weight: number }> = [];
  if (resumeIdx !== -1) {
    markers.push({ idx: resumeIdx, marker: RESUME_MARKER, weight: 0.45 });
  }
  if (jdIdx !== -1) {
    markers.push({ idx: jdIdx, marker: JD_MARKER, weight: 0.3 });
  }
  markers.sort((a, b) => a.idx - b.idx);

  const sections: ContextSection[] = [];
  const notesBody = clean.slice(0, markers[0].idx).trim();
  if (notesBody) {
    sections.push({ header: "", body: notesBody, weight: 0.25 });
  }

  for (let i = 0; i < markers.length; i++) {
    const start = markers[i].idx + markers[i].marker.length;
    const end = i + 1 < markers.length ? markers[i + 1].idx : clean.length;
    const body = clean.slice(start, end).trim();
    if (body) {
      sections.push({
        header: markers[i].marker,
        body,
        weight: markers[i].weight,
      });
    }
  }

  return sections.length > 1 ? sections : null;
}

/**
 * Trim oversized interview context (notes + resume + JD) to fit within a
 * token budget using lazily loaded `gpt-tokenizer` (falling back to
 * character-based estimation if the tokenizer chunk fails to load).
 *
 * When structured sections (`--- RESUME ---`, `--- JOB DESCRIPTION ---`) are
 * present, allocates the budget proportionally across all present sections
 * (redistributing unused tokens from shorter sections) so a long resume never
 * silently chops off the Job Description or Interview Notes.
 */
export async function truncateContextForBudget(
  bg: string,
  maxTokens: number,
): Promise<string> {
  const clean = bg.trim();
  if (!clean || maxTokens <= 0) return "";
  const encode = await loadTokenizer();
  if (countTokensSafe(clean, encode) <= maxTokens) return clean;

  const sections = splitContextSections(clean);
  if (!sections) {
    return clipSingleBlock(clean, maxTokens, encode);
  }

  // Reserve overhead for section headers + separators.
  const headerOverhead = sections.reduce(
    (sum, s) => sum + (s.header ? countTokensSafe(s.header, encode) + 4 : 2),
    0,
  );
  if (maxTokens <= headerOverhead + sections.length * 8) {
    return clipSingleBlock(clean, maxTokens, encode);
  }
  const usableBudget = maxTokens - headerOverhead;

  // Measure natural token sizes and redistribute surplus from sections that
  // fit under their proportional share.
  const measured = sections.map((s) => ({
    ...s,
    tokens: countTokensSafe(s.body, encode),
    allocated: 0,
    settled: false,
  }));

  let remainingBudget = usableBudget;
  for (let pass = 0; pass < measured.length; pass++) {
    const unsettled = measured.filter((m) => !m.settled);
    if (unsettled.length === 0) break;
    const totalWeight = unsettled.reduce((sum, m) => sum + m.weight, 0);
    let anySettled = false;

    for (const item of unsettled) {
      const share = Math.floor((remainingBudget * item.weight) / totalWeight);
      if (item.tokens <= share) {
        item.allocated = item.tokens;
        item.settled = true;
        remainingBudget -= item.tokens;
        anySettled = true;
      }
    }

    if (!anySettled) {
      for (const item of unsettled) {
        item.allocated = Math.max(
          8,
          Math.floor((remainingBudget * item.weight) / totalWeight),
        );
        item.settled = true;
      }
      break;
    }
  }

  const rebuilt = measured
    .map((item) => {
      const clipped =
        item.tokens <= item.allocated
          ? item.body
          : clipSingleBlock(item.body, item.allocated, encode);
      return item.header ? `${item.header}\n${clipped}` : clipped;
    })
    .filter(Boolean)
    .join("\n\n");

  return countTokensSafe(rebuilt, encode) <= maxTokens
    ? rebuilt
    : clipSingleBlock(rebuilt, maxTokens, encode);
}
