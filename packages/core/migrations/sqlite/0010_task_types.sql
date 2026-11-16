ALTER TABLE `tasks` ADD `type` text DEFAULT 'task' NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `epic_id` text;--> statement-breakpoint
CREATE INDEX `tasks_epic_id_idx` ON `tasks` (`epic_id`);