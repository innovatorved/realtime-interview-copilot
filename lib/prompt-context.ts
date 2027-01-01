/** Build the interview background block from notes + resume/JD + supporting documents. */

import {
  BoundedLruCache,
  countTokens,
  type BoundedLruCacheStats,
} from "@/lib/token-cache";
import type { SupportingDocument } from "@/lib/types";

const RESUME_MARKER = "--- RESUME ---";
const JD_MARKER = "--- JOB DESCRIPTION ---";
const SUPPORTING_MATERIAL_MARKER_RE =
  /^--- SUPPORTING MATERIAL \[[^\r\n\]]+\]: [^\r\n]+ ---$/gm;

function sanitizeMarkerLabel(label: string): string {
  const cleaned = label
    .replace(/[\r\n]+/g, " ")
    .replace(/---+/g, "-")
    .trim();
  return cleaned || "Untitled";
}

export function formatSupportingDocMarker(
  doc: Pick<SupportingDocument, "category" | "title" | "fileName">,
): string {
  const label = sanitizeMarkerLabel(doc.title || doc.fileName);
  return `--- SUPPORTING MATERIAL [${doc.category}]: ${label} ---`;
}

interface BuildContextBlockArgs {
  resumeText?: string | null;
  jobDescription?: string | null;
  existingBg?: string;
  supportingDocs?: SupportingDocument[];
}

export function buildContextBlock({
  resumeText,
  jobDescription,
  existingBg = "",
  supportingDocs = [],
}: BuildContextBlockArgs): string {
  const parts: string[] = [];
  const base = existingBg.trim();
  if (base) parts.push(base);

  const resume = resumeText?.trim();
  if (resume) {
    parts.push(`${RESUME_MARKER}\n${resume}`);
  }

  const jd = jobDescription?.trim();
  if (jd) {
    parts.push(`${JD_MARKER}\n${jd}`);
  }

  for (const doc of supportingDocs) {
    if (!doc.enabled) continue;
    const content = doc.content.trim();
    if (!content) continue;
    parts.push(`${formatSupportingDocMarker(doc)}\n${content}`);
  }

  return parts.join("\n\n");
}

export function hasAttachedContext(fields: {
  resumeText?: string | null;
  jobDescription?: string | null;
  supportingDocs?: SupportingDocument[];
}): boolean {
  const hasSupporting = Boolean(
    fields.supportingDocs?.some((doc) => doc.enabled && doc.content.trim()),
  );
  return !!(
    fields.resumeText?.trim() ||
    fields.jobDescription?.trim() ||
    hasSupporting
  );
}

export const TRUNCATE_CONTEXT_CACHE_MAX_ENTRIES = 128;
export const TRUNCATE_CONTEXT_CACHE_MAX_BYTES = 4 * 1024 * 1024;

const truncateContextCache = new BoundedLruCache<string>({
  maxEntries: TRUNCATE_CONTEXT_CACHE_MAX_ENTRIES,
  maxBytes: TRUNCATE_CONTEXT_CACHE_MAX_BYTES,
});

/** Clear the memoized context-truncation cache (primarily for tests). */
export function clearTruncateContextCache(): void {
  truncateContextCache.clear();
}

/** Inspect current size and byte usage of the context-truncation cache. */
export function getTruncateContextCacheStats(): BoundedLruCacheStats {
  return truncateContextCache.stats();
}

function countTokensSafe(text: string): number {
  return countTokens(text);
}

const TRUNCATION_SUFFIX = "\n[…truncated to fit token budget]";
function getTruncationSuffixTokens(): number {
  return countTokensSafe(TRUNCATION_SUFFIX);
}

function clipSingleBlock(text: string, maxTokens: number): string {
  const clean = text.trim();
  if (!clean || maxTokens <= 0) return "";
  const totalTokens = countTokensSafe(clean);
  if (totalTokens <= maxTokens) return clean;

  const suffixTokens = getTruncationSuffixTokens();
  const includeSuffix = maxTokens > suffixTokens + 4;
  const contentBudget = includeSuffix ? maxTokens - suffixTokens : maxTokens;
  const ratio = contentBudget / Math.max(1, totalTokens);
  let charCap = Math.max(1, Math.floor(clean.length * ratio * 0.92));
  for (let i = 0; i < 6; i++) {
    const slice = clean.slice(0, charCap).trimEnd();
    const count = countTokensSafe(slice);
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

function findSupportingMaterialMarkers(
  text: string,
): Array<{ idx: number; marker: string }> {
  const found: Array<{ idx: number; marker: string }> = [];
  SUPPORTING_MATERIAL_MARKER_RE.lastIndex = 0;
  for (
    let match = SUPPORTING_MATERIAL_MARKER_RE.exec(text);
    match !== null;
    match = SUPPORTING_MATERIAL_MARKER_RE.exec(text)
  ) {
    found.push({ idx: match.index, marker: match[0] });
  }
  return found;
}

function splitContextSections(clean: string): ContextSection[] | null {
  const resumeIdx = findAnchoredMarker(clean, RESUME_MARKER);
  const jdIdx = findAnchoredMarker(clean, JD_MARKER);
  const supportingMarkers = findSupportingMaterialMarkers(clean);
  if (resumeIdx === -1 && jdIdx === -1 && supportingMarkers.length === 0) {
    return null;
  }

  const hasSupporting = supportingMarkers.length > 0;
  const notesWeight = hasSupporting ? 0.15 : 0.25;
  const resumeWeight = hasSupporting ? 0.35 : 0.45;
  const jdWeight = hasSupporting ? 0.2 : 0.3;
  const supportingWeightEach = hasSupporting
    ? 0.3 / supportingMarkers.length
    : 0;

  const markers: Array<{ idx: number; marker: string; weight: number }> = [];
  if (resumeIdx !== -1) {
    markers.push({
      idx: resumeIdx,
      marker: RESUME_MARKER,
      weight: resumeWeight,
    });
  }
  if (jdIdx !== -1) {
    markers.push({ idx: jdIdx, marker: JD_MARKER, weight: jdWeight });
  }
  for (const sm of supportingMarkers) {
    markers.push({
      idx: sm.idx,
      marker: sm.marker,
      weight: supportingWeightEach,
    });
  }
  markers.sort((a, b) => a.idx - b.idx);

  const sections: ContextSection[] = [];
  const notesBody = clean.slice(0, markers[0].idx).trim();
  if (notesBody) {
    sections.push({ header: "", body: notesBody, weight: notesWeight });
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
 * token budget using `gpt-tokenizer`.
 *
 * When structured sections (`--- RESUME ---`, `--- JOB DESCRIPTION ---`) are
 * present, allocates the budget proportionally across all present sections
 * (redistributing unused tokens from shorter sections) so a long resume never
 * silently chops off the Job Description or Interview Notes.
 */
function computeTruncatedContext(clean: string, maxTokens: number): string {
  if (countTokensSafe(clean) <= maxTokens) return clean;

  const sections = splitContextSections(clean);
  if (!sections) {
    return clipSingleBlock(clean, maxTokens);
  }

  // Reserve overhead for section headers + separators.
  const headerOverhead = sections.reduce(
    (sum, s) => sum + (s.header ? countTokensSafe(s.header) + 4 : 2),
    0,
  );
  if (maxTokens <= headerOverhead + sections.length * 8) {
    return clipSingleBlock(clean, maxTokens);
  }
  const usableBudget = maxTokens - headerOverhead;

  // Measure natural token sizes and redistribute surplus from sections that
  // fit under their proportional share.
  const measured = sections.map((s) => ({
    ...s,
    tokens: countTokensSafe(s.body),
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
          : clipSingleBlock(item.body, item.allocated);
      return item.header ? `${item.header}\n${clipped}` : clipped;
    })
    .filter(Boolean)
    .join("\n\n");

  return countTokensSafe(rebuilt) <= maxTokens
    ? rebuilt
    : clipSingleBlock(rebuilt, maxTokens);
}

export function truncateContextForBudget(
  bg: string,
  maxTokens: number,
): string {
  const clean = bg.trim();
  if (!clean || maxTokens <= 0) return "";

  const cacheKey = `${maxTokens}\0${clean}`;
  const cached = truncateContextCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const result = computeTruncatedContext(clean, maxTokens);
  truncateContextCache.set(cacheKey, result, result.length * 2);
  return result;
}
