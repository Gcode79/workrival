CREATE TABLE `network_social_connections` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`provider` enum('instagram','facebook','tiktok','youtube') NOT NULL,
	`providerAccountId` varchar(255) NOT NULL,
	`displayName` varchar(255) NOT NULL,
	`scopes` varchar(1000) NOT NULL,
	`credentialCiphertext` mediumtext NOT NULL,
	`accessTokenExpiresAt` timestamp,
	`refreshTokenExpiresAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `network_social_connections_id` PRIMARY KEY(`id`),
	CONSTRAINT `network_social_user_provider_uq` UNIQUE(`userId`,`provider`),
	CONSTRAINT `network_social_provider_account_uq` UNIQUE(`provider`,`providerAccountId`)
);
--> statement-breakpoint
CREATE TABLE `network_social_oauth_states` (
	`stateHash` char(64) NOT NULL,
	`userId` int NOT NULL,
	`provider` enum('instagram','facebook','tiktok','youtube') NOT NULL,
	`pkceVerifierCiphertext` mediumtext,
	`expiresAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `network_social_oauth_states_stateHash` PRIMARY KEY(`stateHash`)
);
--> statement-breakpoint
ALTER TABLE `network_uploads` ADD `uploadId` varchar(36);--> statement-breakpoint
ALTER TABLE `network_uploads` ADD `tusSessionUrl` text;--> statement-breakpoint
ALTER TABLE `network_uploads` ADD `tusSignatureVerified` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `network_uploads` ADD CONSTRAINT `network_upload_upload_id_uq` UNIQUE(`uploadId`);--> statement-breakpoint
ALTER TABLE `network_social_connections` ADD CONSTRAINT `network_social_connections_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_social_oauth_states` ADD CONSTRAINT `network_social_oauth_states_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `network_social_oauth_expiry_idx` ON `network_social_oauth_states` (`expiresAt`);