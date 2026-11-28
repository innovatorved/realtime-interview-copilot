/** Build the interview background block from notes + resume/JD. */

import { encode } from "gpt-tokenizer";

interface BuildContextBlockArgs {
  resumeText?: string | null;
  jobDescription?: string | null;
  existingBg?: string;
}

export function buildContextBlock({
  resumeText,
  jobDescription,
  existingBg = "",
}: BuildContextBlockArgs): string {
  const parts: string[] = [];
  const base = existingBg.trim();
  if (base) parts.push(base);

  const resume = resumeText?.trim();
  if (resume) {
    parts.push(`\n\n--- RESUME ---\n${resume}`);
  }

  const jd = jobDescription?.trim();
  if (jd) {
    parts.push(`\n\n--- JOB DESCRIPTION ---\n${jd}`);
  }

  return parts.join("");
}

export function hasAttachedContext(fields: {
  resumeText?: string | null;
  jobDescription?: string | null;
}): boolean {
  return !!(fields.resumeText?.trim() || fields.jobDescription?.trim());
}

/**
 * Trim oversized interview context (notes + resume + JD) to fit within a
 * token budget using `gpt-tokenizer`, preserving the beginning (notes/summary).
 */
export function truncateContextForBudget(
  bg: string,
  maxTokens: number,
): string {
  const clean = bg.trim();
  if (!clean || maxTokens <= 0) return "";
  try {
    const tokens = encode(clean);
    if (tokens.length <= maxTokens) return clean;
    const ratio = maxTokens / tokens.length;
    let charCap = Math.max(80, Math.floor(clean.length * ratio * 0.92));
    for (let i = 0; i < 3; i++) {
      const slice = clean.slice(0, charCap).trimEnd();
      const count = encode(slice).length;
      if (count <= maxTokens) {
        return `${slice}\n[…context truncated to fit token budget]`;
      }
      charCap = Math.max(
        60,
        Math.floor((charCap * maxTokens) / Math.max(1, count) * 0.9),
      );
    }
    return `${clean.slice(0, charCap).trimEnd()}\n[…context truncated]`;
  } catch {
    const charCap = maxTokens * 4;
    return clean.length <= charCap
      ? clean
      : `${clean.slice(0, charCap).trimEnd()}\n[…context truncated]`;
  }
}
