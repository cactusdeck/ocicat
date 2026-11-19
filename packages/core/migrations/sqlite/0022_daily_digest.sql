ALTER TABLE `users` ADD `digest_last_sent_on` text;--> statement-breakpoint
CREATE INDEX `users_digest_enabled_digest_hour_idx` ON `users` (`digest_enabled`,`digest_hour`);