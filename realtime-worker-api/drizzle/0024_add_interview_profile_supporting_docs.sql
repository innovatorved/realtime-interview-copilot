-- Add nullable JSON column for categorized supporting documents on interview profiles.
ALTER TABLE interview_profile ADD COLUMN supportingDocsJson TEXT;
