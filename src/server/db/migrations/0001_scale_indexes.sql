DROP INDEX "confirmations_user_idx";--> statement-breakpoint
ALTER TABLE "tool_calls" ALTER COLUMN "id" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "tool_calls" ALTER COLUMN "id" SET MAXVALUE 9223372036854775807;--> statement-breakpoint
ALTER TABLE "confirmations" ADD COLUMN "context_hash" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX "confirmations_user_created_idx" ON "confirmations" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "confirmations_expires_idx" ON "confirmations" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "rate_limits_window_idx" ON "rate_limits" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "sessions_expires_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "tool_calls_created_idx" ON "tool_calls" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "users_eval_created_idx" ON "users" USING btree ("created_at") WHERE "users"."is_eval";