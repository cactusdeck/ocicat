CREATE TABLE `webhook_event_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`webhook_id` text NOT NULL,
	`event_id` text NOT NULL,
	`event` text NOT NULL,
	`workspace_id` text NOT NULL,
	`project_id` text,
	`task_id` text,
	`comment_id` text,
	`actor_id` text,
	`changes` text,
	`at` integer NOT NULL,
	`attempt` integer DEFAULT 0 NOT NULL,
	`next_at` integer NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`status` integer,
	`duration_ms` integer,
	`created_at` integer NOT NULL,
	`last_at` integer,
	FOREIGN KEY (`webhook_id`) REFERENCES `webhooks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `webhook_event_deliveries_state_next_at_idx` ON `webhook_event_deliveries` (`state`,`next_at`);--> statement-breakpoint
CREATE INDEX `webhook_event_deliveries_webhook_id_created_at_idx` ON `webhook_event_deliveries` (`webhook_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `webhooks` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`url` text NOT NULL,
	`events` text NOT NULL,
	`project_ids` text,
	`active` integer DEFAULT true NOT NULL,
	`allow_private` integer DEFAULT false NOT NULL,
	`secret_enc` text NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`paused_reason` text,
	`last_status` integer,
	`last_at` integer,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `webhooks_workspace_id_idx` ON `webhooks` (`workspace_id`);