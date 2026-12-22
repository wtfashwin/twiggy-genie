-- Normalise legacy rows first, so the CHECKs below accept them. Login already lower-cases the email it looks up.
-- Two rows whose emails differ only in case would now collide on the unique index and stop this migration;
-- find them first: select lower(email), count(*) from users group by 1 having count(*) > 1;
UPDATE "users" SET "email" = lower("email") WHERE "email" <> lower("email");--> statement-breakpoint
UPDATE "profiles" SET "budget_inr" = NULL WHERE "budget_inr" < 1 OR "budget_inr" > 1000000;--> statement-breakpoint
UPDATE "profiles" SET "lat" = least(greatest("lat", -90), 90), "lng" = least(greatest("lng", -180), 180) WHERE "lat" NOT BETWEEN -90 AND 90 OR "lng" NOT BETWEEN -180 AND 180;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "address_line" text;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "h3_cell" text;--> statement-breakpoint
CREATE INDEX "profiles_h3_idx" ON "profiles" USING btree ("h3_cell");--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_budget_chk" CHECK ("profiles"."budget_inr" is null or "profiles"."budget_inr" between 1 and 1000000);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_lat_chk" CHECK ("profiles"."lat" between -90 and 90);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_lng_chk" CHECK ("profiles"."lng" between -180 and 180);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_addr_line_chk" CHECK ("profiles"."address_line" is null or char_length("profiles"."address_line") between 1 and 200);--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_h3_chk" CHECK ("profiles"."h3_cell" is null or "profiles"."h3_cell" ~ '^[0-9a-f]{15}$');--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_diet_chk" CHECK ("profiles"."diet" in ('veg', 'eggetarian', 'jain', 'nonveg'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_lower_chk" CHECK ("users"."email" is null or "users"."email" = lower("users"."email"));