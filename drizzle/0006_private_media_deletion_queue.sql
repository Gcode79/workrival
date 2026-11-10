CREATE TABLE `network_media_deletion_queue` (
	`storageKey` varchar(180) NOT NULL,
	`attempts` int NOT NULL DEFAULT 0,
	`nextAttemptAt` timestamp NOT NULL DEFAULT (now()),
	`leaseUntil` timestamp,
	`lastError` varchar(80),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `network_media_deletion_queue_storageKey` PRIMARY KEY(`storageKey`)
);
--> statement-breakpoint
ALTER TABLE `network_uploads` MODIFY COLUMN `status` enum('reserved','completed','deleting','deleted') NOT NULL DEFAULT 'reserved';--> statement-breakpoint
ALTER TABLE `network_media_deletion_queue` ADD CONSTRAINT `network_media_delete_upload_fk` FOREIGN KEY (`storageKey`) REFERENCES `network_uploads`(`storageKey`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `network_media_deletion_due_idx` ON `network_media_deletion_queue` (`nextAttemptAt`);