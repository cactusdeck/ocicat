CREATE TABLE `custom_field_options` (
	`id` text PRIMARY KEY NOT NULL,
	`field_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`position` text NOT NULL,
	FOREIGN KEY (`field_id`) REFERENCES `custom_fields`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `custom_field_options_field_id_idx` ON `custom_field_options` (`field_id`);--> statement-breakpoint
CREATE TABLE `custom_fields` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`search_name` text NOT NULL,
	`kind` text NOT NULL,
	`position` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `custom_fields_project_id_search_name_unique` ON `custom_fields` (`project_id`,`search_name`);--> statement-breakpoint
CREATE TABLE `task_field_values` (
	`task_id` text NOT NULL,
	`field_id` text NOT NULL,
	`text_value` text,
	`number_value` real,
	`date_value` text,
	`option_id` text,
	`user_id` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`task_id`, `field_id`),
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`field_id`) REFERENCES `custom_fields`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`option_id`) REFERENCES `custom_field_options`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `task_field_values_field_id_option_id_idx` ON `task_field_values` (`field_id`,`option_id`);--> statement-breakpoint
CREATE INDEX `task_field_values_field_id_user_id_idx` ON `task_field_values` (`field_id`,`user_id`);