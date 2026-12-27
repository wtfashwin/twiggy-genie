-- NOT VALID: new and changed rows are checked now; rows already stored are not scanned, so an old odd row cannot stop the migration. Find them with the selects in docs/how-to/deploy-to-vercel-and-neon.md, fix them, then run ALTER TABLE ... VALIDATE CONSTRAINT <name>.
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_qty_chk" CHECK ("cart_items"."qty" > 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "confirmations" ADD CONSTRAINT "confirmations_total_chk" CHECK ("confirmations"."total_inr" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "dishes" ADD CONSTRAINT "dishes_price_chk" CHECK ("dishes"."price_inr" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_total_chk" CHECK ("orders"."total_inr" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_refund_chk" CHECK ("orders"."refund_inr" is null or "orders"."refund_inr" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_password_needs_email_chk" CHECK ("users"."password_hash" is null or "users"."email" is not null) NOT VALID;