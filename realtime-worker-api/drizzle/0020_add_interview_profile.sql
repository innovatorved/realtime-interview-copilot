-- Add cloud-synced multi-profile interview contexts and migrate legacy singleton rows.
CREATE TABLE IF NOT EXISTS interview_profile (
  id TEXT PRIMARY KEY NOT NULL,
  userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  company TEXT,
  stage TEXT,
  interviewNotes TEXT,
  resumeText TEXT,
  resumeFileName TEXT,
  jobDescription TEXT,
  isActive INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS interview_profile_user_idx ON interview_profile (userId);
CREATE INDEX IF NOT EXISTS interview_profile_user_active_idx ON interview_profile (userId, isActive);
CREATE INDEX IF NOT EXISTS interview_profile_user_updated_idx ON interview_profile (userId, updatedAt);

INSERT OR IGNORE INTO interview_profile (
  id,
  userId,
  name,
  company,
  stage,
  interviewNotes,
  resumeText,
  resumeFileName,
  jobDescription,
  isActive,
  createdAt,
  updatedAt
)
SELECT
  'legacy-' || uic.userId,
  uic.userId,
  'Default Profile',
  NULL,
  NULL,
  uic.interviewNotes,
  uic.resumeText,
  uic.resumeFileName,
  uic.jobDescription,
  1,
  uic.updatedAt,
  uic.updatedAt
FROM user_interview_context uic
WHERE NOT EXISTS (
  SELECT 1 FROM interview_profile ip WHERE ip.userId = uic.userId
);
