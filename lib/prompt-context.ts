/** Pure render-time helpers for interview background context (notes + resume/JD). */

export const RESUME_MARKER = "--- RESUME ---";
export const JD_MARKER = "--- JOB DESCRIPTION ---";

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
    parts.push(`${RESUME_MARKER}\n${resume}`);
  }

  const jd = jobDescription?.trim();
  if (jd) {
    parts.push(`${JD_MARKER}\n${jd}`);
  }

  return parts.join("\n\n");
}

export function hasAttachedContext(fields: {
  resumeText?: string | null;
  jobDescription?: string | null;
}): boolean {
  return !!(fields.resumeText?.trim() || fields.jobDescription?.trim());
}
