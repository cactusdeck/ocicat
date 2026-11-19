CREATE TABLE `integration_deliveries` (
	`integration_id` text NOT NULL,
	`delivery_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`integration_id`, `delivery_id`),
	FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `integration_deliveries_created_at_idx` ON `integration_deliveries` (`created_at`);--> statement-breakpoint
CREATE TABLE `integrations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`secret_enc` text NOT NULL,
	`move_on_open` integer DEFAULT true NOT NULL,
	`move_on_merge` integer DEFAULT true NOT NULL,
	`last_event_at` integer,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `integrations_workspace_id_idx` ON `integrations` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `task_links` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`provider` text NOT NULL,
	`kind` text NOT NULL,
	`external_id` text NOT NULL,
	`repo` text NOT NULL,
	`number` integer,
	`sha` text,
	`title` text NOT NULL,
	`state` text NOT NULL,
	`author` text,
	`url` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_links_external_id_idx` ON `task_links` (`external_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_links_task_id_external_id_unique` ON `task_links` (`task_id`,`external_id`);