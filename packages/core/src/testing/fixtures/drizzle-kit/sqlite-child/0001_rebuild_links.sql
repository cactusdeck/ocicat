PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ext_demo_links` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text,
	`weight` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `ext_demo_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_ext_demo_links`("id", "item_id", "weight") SELECT "id", "item_id", "weight" FROM `ext_demo_links`;--> statement-breakpoint
DROP TABLE `ext_demo_links`;--> statement-breakpoint
ALTER TABLE `__new_ext_demo_links` RENAME TO `ext_demo_links`;--> statement-breakpoint
PRAGMA foreign_keys=ON;