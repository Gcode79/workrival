-- Drain and stop all old upload handlers before this migration; do not resume
-- upload traffic until every instance runs the reservation-aware server code.
-- Previously orphaned objects have no database row and require a storage audit.
CREATE TABLE `network_upload_budget_lock` (
	`id` int NOT NULL,
	CONSTRAINT `network_upload_budget_lock_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB;
--> statement-breakpoint
-- Ensure inserts and rollbacks of reservation rows are transactional too.
ALTER TABLE `network_uploads` ENGINE=InnoDB;
--> statement-breakpoint
-- Existing rows were registered only after storagePut succeeded.
ALTER TABLE `network_uploads` ADD `status` enum('reserved','completed') DEFAULT 'completed' NOT NULL;
--> statement-breakpoint
-- New rows must never be publishable by default.
ALTER TABLE `network_uploads` MODIFY COLUMN `status` enum('reserved','completed') DEFAULT 'reserved' NOT NULL;
--> statement-breakpoint
-- Insert last: a missing lock row causes the upload path to fail closed.
INSERT INTO `network_upload_budget_lock` (`id`) VALUES (1);
