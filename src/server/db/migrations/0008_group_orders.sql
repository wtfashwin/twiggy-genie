CREATE TABLE "group_contributions" (
	"group_id" text NOT NULL,
	"user_id" text NOT NULL,
	"dish_id" text NOT NULL,
	"qty" integer NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_contributions_group_id_user_id_dish_id_pk" PRIMARY KEY("group_id","user_id","dish_id"),
	CONSTRAINT "group_contributions_qty_chk" CHECK ("group_contributions"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "group_members" (
	"user_id" text PRIMARY KEY NOT NULL,
	"group_id" text NOT NULL,
	"role" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_members_role_chk" CHECK ("group_members"."role" in ('host', 'member'))
);
--> statement-breakpoint
CREATE TABLE "group_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"host_id" text NOT NULL,
	"token_hash" text,
	"status" text DEFAULT 'open' NOT NULL,
	"max_members" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_reason" text,
	CONSTRAINT "group_orders_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "group_orders_status_chk" CHECK ("group_orders"."status" in ('open', 'closed', 'placed')),
	CONSTRAINT "group_orders_closed_reason_chk" CHECK ("group_orders"."closed_reason" is null or "group_orders"."closed_reason" in ('host_closed', 'expired', 'placed')),
	CONSTRAINT "group_orders_max_members_chk" CHECK ("group_orders"."max_members" between 2 and 10)
);
--> statement-breakpoint
ALTER TABLE "group_contributions" ADD CONSTRAINT "group_contributions_group_id_group_orders_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_contributions" ADD CONSTRAINT "group_contributions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_contributions" ADD CONSTRAINT "group_contributions_dish_id_dishes_id_fk" FOREIGN KEY ("dish_id") REFERENCES "public"."dishes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_group_orders_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_host_id_users_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_members_group_idx" ON "group_members" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "group_orders_one_open_per_host_idx" ON "group_orders" USING btree ("host_id") WHERE "group_orders"."status" = 'open';--> statement-breakpoint
CREATE INDEX "group_orders_open_expiry_idx" ON "group_orders" USING btree ("expires_at") WHERE "group_orders"."status" = 'open';--> statement-breakpoint
CREATE INDEX "group_orders_closed_idx" ON "group_orders" USING btree ("closed_at") WHERE "group_orders"."status" <> 'open';