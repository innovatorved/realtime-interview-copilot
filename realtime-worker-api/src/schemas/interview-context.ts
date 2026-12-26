/** Zod schemas for per-user interview context and multi-profile contexts. */

import { z } from "zod";

export const MAX_RESUME_TEXT_CHARS = 6000;
export const MAX_JD_TEXT_CHARS = 4000;
export const MAX_INTERVIEW_NOTES_CHARS = 4000;
export const MAX_PROFILES_PER_USER = 20;
export const MAX_PROFILE_NAME_CHARS = 120;
export const MAX_COMPANY_CHARS = 120;
export const MAX_STAGE_CHARS = 80;

export const interviewContextPatchSchema = z.object({
  interviewNotes: z
    .string()
    .max(MAX_INTERVIEW_NOTES_CHARS)
    .nullable()
    .optional(),
  resumeText: z.string().max(MAX_RESUME_TEXT_CHARS).nullable().optional(),
  resumeFileName: z.string().max(255).nullable().optional(),
  jobDescription: z.string().max(MAX_JD_TEXT_CHARS).nullable().optional(),
});

export const interviewProfileCreateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(MAX_PROFILE_NAME_CHARS)
    .optional(),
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
  isActive: z.boolean().optional(),
});

export const interviewProfilePatchSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(MAX_PROFILE_NAME_CHARS)
    .optional(),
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
});
