ALTER TABLE "ext_demo_items" DROP CONSTRAINT "ext_demo_items_code_unique";--> statement-breakpoint
DROP INDEX "ext_demo_items_qty";--> statement-breakpoint
ALTER TABLE "ext_demo_items" ALTER COLUMN "qty" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "ext_demo_items" ALTER COLUMN "qty" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ext_demo_items" ADD COLUMN "extra" text;--> statement-breakpoint
CREATE UNIQUE INDEX "ext_demo_items_code" ON "ext_demo_items" USING btree ("code");--> statement-breakpoint
ALTER TABLE "ext_demo_items" ADD CONSTRAINT "qty_ok" CHECK ("ext_demo_items"."qty" >= 0);