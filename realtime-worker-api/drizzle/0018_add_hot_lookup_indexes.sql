CREATE INDEX IF NOT EXISTS `verification_identifier_idx` ON `verification` (`identifier`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `verification_expires_at_idx` ON `verification` (`expiresAt`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `account_user_id_idx` ON `account` (`userId`);
