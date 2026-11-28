-- Optional targeting columns for announcements:
--  - belowAppVersion: semver upper-bound (e.g. '0.24.1'); hide for clients >= this version.
--  - targetPlatform: NULL/'all' (everyone), 'macos', or 'windows'.
ALTER TABLE app_announcement ADD COLUMN belowAppVersion text;
ALTER TABLE app_announcement ADD COLUMN targetPlatform text;
