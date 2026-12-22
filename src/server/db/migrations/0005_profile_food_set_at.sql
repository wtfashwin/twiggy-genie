ALTER TABLE "profiles" ADD COLUMN "food_set_at" timestamp with time zone;--> statement-breakpoint
-- Accounts that existed before this column chose their food at sign-up (or are test users), so they count as set.
UPDATE "profiles" SET "food_set_at" = now();
