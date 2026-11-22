PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ext_demo_items` (
	`id` text PRIMARY KEY NOT NULL,
	`qty` integer DEFAULT 0 NOT NULL,
	`code` text,
	CONSTRAINT "qty_ok" CHECK("__new_ext_demo_items"."qty" >= 0)
);
--> statement-breakpoint
INSERT INTO `__new_ext_demo_items`("id", "qty", "code") SELECT "id", "qty", "code" FROM `ext_demo_items`;--> statement-breakpoint
DROP TABLE `ext_demo_items`;--> statement-breakpoint
ALTER TABLE `__new_ext_demo_items` RENAME TO `ext_demo_items`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `ext_demo_items_code_unique` ON `ext_demo_items` (`code`);--> statement-breakpoint
CREATE INDEX `ext_demo_items_qty` ON `ext_demo_items` (`qty`);