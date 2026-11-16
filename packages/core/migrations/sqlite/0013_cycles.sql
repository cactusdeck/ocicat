CREATE TABLE `cycles` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`number` integer NOT NULL,
	`name` text,
	`start_date` text NOT NULL,
	`end_date` text NOT NULL,
	`closed_at` integer,
	`summary` text,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `cycles_project_id_start_date_idx` ON `cycles` (`project_id`,`start_date`);--> statement-breakpoint
CREATE UNIQUE INDEX `cycles_project_id_number_unique` ON `cycles` (`project_id`,`number`);--> statement-breakpoint
ALTER TABLE `projects` ADD `cycles_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `projects` ADD `cycle_weeks` integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `cycle_id` text;--> statement-breakpoint
CREATE INDEX `tasks_cycle_id_idx` ON `tasks` (`cycle_id`);