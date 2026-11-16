CREATE TABLE `milestones` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`target_date` text,
	`closed_at` integer,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `milestones_workspace_id_name_key_unique` ON `milestones` (`workspace_id`,`name_key`);--> statement-breakpoint
ALTER TABLE `tasks` ADD `milestone_id` text;--> statement-breakpoint
CREATE INDEX `tasks_milestone_id_idx` ON `tasks` (`milestone_id`);