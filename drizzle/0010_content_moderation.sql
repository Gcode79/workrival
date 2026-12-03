ALTER TABLE `network_reports` MODIFY COLUMN `projectId` int;--> statement-breakpoint
ALTER TABLE `network_profiles` ADD `moderationHidden` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `network_reports` ADD `profileUserId` int;--> statement-breakpoint
ALTER TABLE `network_reports` ADD `challengeId` int;--> statement-breakpoint
ALTER TABLE `network_reports` ADD CONSTRAINT `network_report_one_target` CHECK ((`network_reports`.`projectId` IS NOT NULL) + (`network_reports`.`profileUserId` IS NOT NULL) + (`network_reports`.`challengeId` IS NOT NULL) = 1);--> statement-breakpoint
ALTER TABLE `network_reports` ADD CONSTRAINT `network_reports_profileUserId_network_profiles_userId_fk` FOREIGN KEY (`profileUserId`) REFERENCES `network_profiles`(`userId`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `network_reports` ADD CONSTRAINT `network_reports_challengeId_network_challenges_id_fk` FOREIGN KEY (`challengeId`) REFERENCES `network_challenges`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `network_report_profile_idx` ON `network_reports` (`profileUserId`);--> statement-breakpoint
CREATE INDEX `network_report_challenge_idx` ON `network_reports` (`challengeId`);