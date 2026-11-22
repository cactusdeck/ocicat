CREATE TABLE "ext_demo_items" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "ext_demo_items_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"qty" integer,
	"code" text,
	CONSTRAINT "ext_demo_items_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "ext_demo_links" (
	"id" text,
	"item_id" text,
	CONSTRAINT "ext_demo_links_id_item_id_pk" PRIMARY KEY("id","item_id")
);
--> statement-breakpoint
ALTER TABLE "ext_demo_links" ADD CONSTRAINT "ext_demo_links_item_id_ext_demo_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."ext_demo_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ext_demo_items_qty" ON "ext_demo_items" USING btree ("qty");