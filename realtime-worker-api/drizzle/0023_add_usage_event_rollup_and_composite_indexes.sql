-- Hourly usage rollup table for scalable admin summaries, composite indexes
-- for paginated event filtering, and idempotent 90-day backfill.
CREATE TABLE IF NOT EXISTS `usage_event_rollup` (
	`bucketStart` integer NOT NULL,
	`action` text NOT NULL,
	`model` text DEFAULT '' NOT NULL,
	`provider` text DEFAULT '' NOT NULL,
	`host` text DEFAULT '' NOT NULL,
	`events` integer DEFAULT 0 NOT NULL,
	`errors` integer DEFAULT 0 NOT NULL,
	`promptChars` integer DEFAULT 0 NOT NULL,
	`responseChars` integer DEFAULT 0 NOT NULL,
	`durationMs` integer DEFAULT 0 NOT NULL,
	`audioSeconds` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`bucketStart`, `action`, `model`, `provider`, `host`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `usage_event_action_created_idx` ON `usage_event` (`action`, `createdAt`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `usage_event_status_created_idx` ON `usage_event` (`status`, `createdAt`);
--> statement-breakpoint
INSERT INTO `usage_event_rollup` (
	`bucketStart`,
	`action`,
	`model`,
	`provider`,
	`host`,
	`events`,
	`errors`,
	`promptChars`,
	`responseChars`,
	`durationMs`,
	`audioSeconds`
)
SELECT
	(`createdAt` / 3600) * 3600 AS `bucketStart`,
	`action`,
	COALESCE(`model`, '') AS `normModel`,
	CASE
		WHEN json_valid(`metadata`) AND json_type(`metadata`, '$.provider') = 'text'
			THEN TRIM(json_extract(`metadata`, '$.provider'))
		ELSE ''
	END AS `normProvider`,
	CASE
		WHEN json_valid(`metadata`) AND json_type(`metadata`, '$.host') = 'text'
			THEN LOWER(TRIM(json_extract(`metadata`, '$.host')))
		ELSE ''
	END AS `normHost`,
	COUNT(*) AS `events`,
	COALESCE(SUM(CASE WHEN `status` != 'ok' THEN 1 ELSE 0 END), 0) AS `errors`,
	COALESCE(SUM(COALESCE(`promptChars`, 0)), 0) AS `promptChars`,
	COALESCE(SUM(COALESCE(`responseChars`, 0)), 0) AS `responseChars`,
	COALESCE(SUM(COALESCE(`durationMs`, 0)), 0) AS `durationMs`,
	COALESCE(
		SUM(
			CASE
				WHEN json_valid(`metadata`)
					AND CAST(COALESCE(json_extract(`metadata`, '$.audioSeconds'), 0) AS INTEGER) > 0
					THEN CAST(json_extract(`metadata`, '$.audioSeconds') AS INTEGER)
				ELSE 0
			END
		),
		0
	) AS `audioSeconds`
FROM `usage_event`
WHERE `createdAt` >= CAST(strftime('%s', 'now') AS INTEGER) - 7776000
GROUP BY 1, 2, 3, 4, 5
ON CONFLICT(`bucketStart`, `action`, `model`, `provider`, `host`) DO UPDATE SET
	`events` = excluded.`events`,
	`errors` = excluded.`errors`,
	`promptChars` = excluded.`promptChars`,
	`responseChars` = excluded.`responseChars`,
	`durationMs` = excluded.`durationMs`,
	`audioSeconds` = excluded.`audioSeconds`;
