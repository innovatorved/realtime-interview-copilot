/** Zod schemas for per-user interview context and multi-profile contexts. */

import { z } from "zod";

export const MAX_RESUME_TEXT_CHARS = 6000;
export const MAX_JD_TEXT_CHARS = 4000;
export const MAX_INTERVIEW_NOTES_CHARS = 4000;
export const MAX_PROFILES_PER_USER = 20;
export const MAX_SUPPORTING_DOCS = 5;
export const MAX_SUPPORTING_DOC_CHARS = 4000;
export const MAX_SUPPORTING_DOCS_TOTAL_CHARS = 16000;
const MAX_PROFILE_NAME_CHARS = 120;
const MAX_COMPANY_CHARS = 120;
const MAX_STAGE_CHARS = 80;
const MAX_SUPPORTING_DOC_ID_CHARS = 100;
const MAX_SUPPORTING_DOC_TITLE_CHARS = 120;
const MAX_SUPPORTING_DOC_FILENAME_CHARS = 255;

export const SUPPORTING_DOC_CATEGORIES = [
  "STAR Stories",
  "Company Brief",
  "Playbook",
  "Project Notes",
  "Other",
] as const;

export type SupportingDocCategory = (typeof SUPPORTING_DOC_CATEGORIES)[number];

export const supportingDocumentSchema = z.object({
  id: z.string().trim().min(1).max(MAX_SUPPORTING_DOC_ID_CHARS),
  title: z.string().trim().min(1).max(MAX_SUPPORTING_DOC_TITLE_CHARS),
  fileName: z.string().trim().min(1).max(MAX_SUPPORTING_DOC_FILENAME_CHARS),
  category: z.enum(SUPPORTING_DOC_CATEGORIES),
  content: z.string().min(1).max(MAX_SUPPORTING_DOC_CHARS),
  enabled: z.boolean(),
});

export type SupportingDocumentInput = z.infer<typeof supportingDocumentSchema>;

export const supportingDocumentsSchema = z
  .array(supportingDocumentSchema)
  .max(
    MAX_SUPPORTING_DOCS,
    `You can attach up to ${MAX_SUPPORTING_DOCS} supporting documents per profile.`,
  )
  .superRefine((docs, ctx) => {
    const seenIds = new Set<string>();
    let totalChars = 0;
    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      if (seenIds.has(doc.id)) {
        ctx.addIssue({
          code: "custom",
          path: [i, "id"],
          message: "Duplicate supporting document id",
        });
      }
      seenIds.add(doc.id);
      totalChars += doc.content.length;
    }
    if (totalChars > MAX_SUPPORTING_DOCS_TOTAL_CHARS) {
      ctx.addIssue({
        code: "custom",
        message: `Combined supporting documents cannot exceed ${MAX_SUPPORTING_DOCS_TOTAL_CHARS} characters.`,
      });
    }
  });

export const interviewContextPatchSchema = z.object({
  interviewNotes: z
    .string()
    .max(MAX_INTERVIEW_NOTES_CHARS)
    .nullable()
    .optional(),
  resumeText: z.string().max(MAX_RESUME_TEXT_CHARS).nullable().optional(),
  resumeFileName: z.string().max(255).nullable().optional(),
  jobDescription: z.string().max(MAX_JD_TEXT_CHARS).nullable().optional(),
  supportingDocs: supportingDocumentsSchema.nullable().optional(),
});

export const interviewProfileCreateSchema = z.object({
  name: z.string().trim().min(1).max(MAX_PROFILE_NAME_CHARS).optional(),
  company: z.string().trim().max(MAX_COMPANY_CHARS).nullable().optional(),
  stage: z.string().trim().max(MAX_STAGE_CHARS).nullable().optional(),
  interviewNotes: z
    .string()
    .max(MAX_INTERVIEW_NOTES_CHARS)
    .nullable()
    .optional(),
  resumeText: z.string().max(MAX_RESUME_TEXT_CHARS).nullable().optional(),
  resumeFileName: z.string().max(255).nullable().optional(),
  jobDescription: z.string().max(MAX_JD_TEXT_CHARS).nullable().optional(),
  supportingDocs: supportingDocumentsSchema.nullable().optional(),
  isActive: z.boolean().optional(),
});

export const interviewProfilePatchSchema = z.object({
  name: z.string().trim().min(1).max(MAX_PROFILE_NAME_CHARS).optional(),
  company: z.string().trim().max(MAX_COMPANY_CHARS).nullable().optional(),
  stage: z.string().trim().max(MAX_STAGE_CHARS).nullable().optional(),
  interviewNotes: z
    .string()
    .max(MAX_INTERVIEW_NOTES_CHARS)
    .nullable()
    .optional(),
  resumeText: z.string().max(MAX_RESUME_TEXT_CHARS).nullable().optional(),
  resumeFileName: z.string().max(255).nullable().optional(),
  jobDescription: z.string().max(MAX_JD_TEXT_CHARS).nullable().optional(),
  supportingDocs: supportingDocumentsSchema.nullable().optional(),
});
