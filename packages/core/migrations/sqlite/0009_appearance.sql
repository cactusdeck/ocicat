CREATE TABLE `brand_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text,
	`storage_key` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `brand_assets_storage_key_unique` ON `brand_assets` (`storage_key`);--> statement-breakpoint
CREATE INDEX `brand_assets_workspace_id_idx` ON `brand_assets` (`workspace_id`);--> statement-breakpoint
ALTER TABLE `workspaces` ADD `appearance` text;