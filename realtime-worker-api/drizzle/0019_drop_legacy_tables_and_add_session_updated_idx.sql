CREATE INDEX IF NOT EXISTS `session_updated_idx` ON `session` (`updatedAt`);
--> statement-breakpoint
DROP TABLE IF EXISTS `quota_balance`;
--> statement-breakpoint
DROP TABLE IF EXISTS `user_model_params`;
--> statement-breakpoint
DROP TABLE IF EXISTS `live_session`;
--> statement-breakpoint
DROP TABLE IF EXISTS `rate_limit`;
