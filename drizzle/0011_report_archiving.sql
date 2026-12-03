ALTER TABLE `network_reports` ADD `archivedAt` timestamp;--> statement-breakpoint
CREATE INDEX `network_report_archive_idx` ON `network_reports` (`archivedAt`,`id`);