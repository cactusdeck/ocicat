CREATE TABLE `ext_demo_items` (
	`id` text PRIMARY KEY NOT NULL,
	`qty` text,
	`code` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ext_demo_items_code_unique` ON `ext_demo_items` (`code`);--> statement-breakpoint
CREATE INDEX `ext_demo_items_qty` ON `ext_demo_items` (`qty`);--> statement-breakpoint
CREATE TABLE `ext_demo_links` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text,
	`weight` text,
	FOREIGN KEY (`item_id`) REFERENCES `ext_demo_items`(`id`) ON UPDATE no action ON DELETE cascade
);
