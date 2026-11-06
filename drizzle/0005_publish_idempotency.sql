-- Deployment: drain/stop old publish writers, back up and migrate before starting
-- the new server, and force old browser clients to reload. Mixed old/new writers
-- or stale clients cannot provide this guarantee. Verify InnoDB and the unique
-- index before reopening traffic. Legacy rows retain NULL; no backfill or deletion.
ALTER TABLE `network_projects` ADD `publishKey` char(32);--> statement-breakpoint
ALTER TABLE `network_projects` ADD `publishFingerprint` char(64);--> statement-breakpoint
ALTER TABLE `network_projects` ADD CONSTRAINT `network_project_user_publish_key_uq` UNIQUE(`userId`,`publishKey`);
