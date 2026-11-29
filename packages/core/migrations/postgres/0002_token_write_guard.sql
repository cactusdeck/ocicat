ALTER TABLE "workspaces" ADD COLUMN "token_write_guard" text COLLATE "C";--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "token_write_guard_who" text COLLATE "C";