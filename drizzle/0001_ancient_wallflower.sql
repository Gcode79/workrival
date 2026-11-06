CREATE TABLE `network_challenge_votes` (
	`id` int AUTO_INCREMENT NOT NULL,
	`challengeId` int NOT NULL,
	`projectId` int NOT NULL,
	`userId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `network_challenge_votes_id` PRIMARY KEY(`id`),
	CONSTRAINT `network_vote_challenge_user_uq` UNIQUE(`challengeId`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `network_challenges` (
	`id` int AUTO_INCREMENT NOT NULL,
	`creatorId` int NOT NULL,
	`title` varchar(160) NOT NULL,
	`profession` varchar(100) NOT NULL,
	`description` text NOT NULL,
	`isExample` boolean NOT NULL DEFAULT false,
	`visibility` enum('public','hidden') NOT NULL DEFAULT 'public',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `network_challenges_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `network_profiles` (
	`userId` int NOT NULL,
	`displayName` varchar(80) NOT NULL,
	`profession` varchar(100) NOT NULL,
	`location` varchar(150),
	`bio` text,
	`openToWork` boolean NOT NULL DEFAULT false,
	`isPublic` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `network_profiles_userId` PRIMARY KEY(`userId`)
);
--> statement-breakpoint
CREATE TABLE `network_project_clips` (
	`id` int AUTO_INCREMENT NOT NULL,
	`projectId` int NOT NULL,
	`storageKey` varchar(180) NOT NULL,
	`stage` enum('before','process','after') NOT NULL,
	`start` double NOT NULL,
	`end` double NOT NULL,
	`caption` varchar(500) NOT NULL DEFAULT '',
	`position` int NOT NULL,
	CONSTRAINT `network_project_clips_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `network_projects` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`title` varchar(160) NOT NULL,
	`description` text NOT NULL,
	`profession` varchar(100) NOT NULL,
	`workType` enum('client','practice') NOT NULL,
	`challengeId` int,
	`visibility` enum('public','hidden') NOT NULL DEFAULT 'public',
	`rightsAttestedAt` timestamp NOT NULL,
	`truthfulAttestedAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `network_projects_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `network_reports` (
	`id` int AUTO_INCREMENT NOT NULL,
	`reporterId` int NOT NULL,
	`projectId` int NOT NULL,
	`reason` varchar(200) NOT NULL,
	`details` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `network_reports_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `network_resumes` (
	`userId` int NOT NULL,
	`filename` varchar(180) NOT NULL,
	`contentBase64` mediumtext NOT NULL,
	`byteLength` int NOT NULL,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `network_resumes_userId` PRIMARY KEY(`userId`)
);
--> statement-breakpoint
CREATE TABLE `network_uploads` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`storageKey` varchar(180) NOT NULL,
	`mimeType` varchar(80) NOT NULL,
	`byteLength` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `network_uploads_id` PRIMARY KEY(`id`),
	CONSTRAINT `network_upload_storage_key_uq` UNIQUE(`storageKey`)
);
--> statement-breakpoint
ALTER TABLE `network_challenge_votes` ADD CONSTRAINT `network_challenge_votes_challengeId_network_challenges_id_fk` FOREIGN KEY (`challengeId`) REFERENCES `network_challenges`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_challenge_votes` ADD CONSTRAINT `network_challenge_votes_projectId_network_projects_id_fk` FOREIGN KEY (`projectId`) REFERENCES `network_projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_challenge_votes` ADD CONSTRAINT `network_challenge_votes_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_challenges` ADD CONSTRAINT `network_challenges_creatorId_users_id_fk` FOREIGN KEY (`creatorId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_profiles` ADD CONSTRAINT `network_profiles_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_project_clips` ADD CONSTRAINT `network_project_clips_projectId_network_projects_id_fk` FOREIGN KEY (`projectId`) REFERENCES `network_projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_project_clips` ADD CONSTRAINT `network_project_clips_storageKey_network_uploads_storageKey_fk` FOREIGN KEY (`storageKey`) REFERENCES `network_uploads`(`storageKey`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_projects` ADD CONSTRAINT `network_projects_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_projects` ADD CONSTRAINT `network_projects_challengeId_network_challenges_id_fk` FOREIGN KEY (`challengeId`) REFERENCES `network_challenges`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_reports` ADD CONSTRAINT `network_reports_reporterId_users_id_fk` FOREIGN KEY (`reporterId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_reports` ADD CONSTRAINT `network_reports_projectId_network_projects_id_fk` FOREIGN KEY (`projectId`) REFERENCES `network_projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_resumes` ADD CONSTRAINT `network_resumes_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_uploads` ADD CONSTRAINT `network_uploads_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `network_vote_project_idx` ON `network_challenge_votes` (`projectId`);--> statement-breakpoint
CREATE INDEX `network_challenge_visibility_idx` ON `network_challenges` (`visibility`,`id`);--> statement-breakpoint
CREATE INDEX `network_clip_project_idx` ON `network_project_clips` (`projectId`,`position`);--> statement-breakpoint
CREATE INDEX `network_project_feed_idx` ON `network_projects` (`visibility`,`id`);--> statement-breakpoint
CREATE INDEX `network_project_challenge_idx` ON `network_projects` (`challengeId`,`visibility`);--> statement-breakpoint
CREATE INDEX `network_project_user_idx` ON `network_projects` (`userId`);--> statement-breakpoint
CREATE INDEX `network_report_project_idx` ON `network_reports` (`projectId`);--> statement-breakpoint
CREATE INDEX `network_upload_user_idx` ON `network_uploads` (`userId`);