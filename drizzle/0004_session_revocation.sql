CREATE TABLE `revoked_sessions` (
	`tokenHash` char(64) NOT NULL,
	`expiresAt` bigint unsigned NOT NULL,
	CONSTRAINT `revoked_sessions_tokenHash` PRIMARY KEY(`tokenHash`)
) ENGINE=InnoDB;
--> statement-breakpoint
CREATE INDEX `revoked_sessions_expiry_idx` ON `revoked_sessions` (`expiresAt`);
