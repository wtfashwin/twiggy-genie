-- Synthetic volume for scale checks: 100,000 users with profiles, carts and tokens, 200,000
-- sessions, 500,000 orders, 600,000 confirmations, 2,000,000 tool-call rows and 300,000 rate-limit
-- rows (about 930 MB). Run it on a scratch database after `pnpm db:setup`, never on production:
--
--   psql "$SCRATCH_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/scale-volume.sql
--
-- Then point a server at it and run `pnpm bench <url> 100` or `pnpm bench <url> 50 <clients>`.
-- User u1 is a heavy user with 10,000 extra orders, for checking per-user queries.
do $$ begin
  if exists (select 1 from users) then raise exception 'scale-volume.sql: users exist; run it only on a scratch database'; end if;
end $$;
set synchronous_commit = off;
-- pnpm db:setup gives the database a statement timeout; these bulk inserts may run longer.
set statement_timeout = 0;
insert into users (id, email, display_name, is_eval, created_at)
  select 'u' || g, case when g % 5 = 0 then null else 'user' || g || '@scale.test' end, 'User ' || g, g % 5 = 0, now() - (g % 43200) * interval '1 minute'
  from generate_series(1, 100000) g;
insert into profiles (user_id, diet, allergens, budget_inr, city, address_label, lat, lng)
  select 'u' || g, (array['veg','eggetarian','jain','nonveg'])[1 + g % 4], case when g % 3 = 0 then array['peanut'] else '{}'::text[] end, 500,
         (array['Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune'])[1 + g % 6], 'centre', 12.97, 77.59
  from generate_series(1, 100000) g;
insert into sessions (id_hash, user_id, expires_at)
  select md5('s' || g), 'u' || (1 + g % 100000), now() + ((g % 60) - 30) * interval '1 day' from generate_series(1, 200000) g;
insert into api_tokens (id, user_id, token_hash, label, prefix, expires_at)
  select 'tok' || g, 'u' || g, md5('t' || g), 'scale', 'twg_sc', now() + interval '7 days' from generate_series(1, 100000) g;
insert into carts (user_id, restaurant_id, version)
  select 'u' || g, case when g % 3 = 1 then 'R' || lpad(((g % 120) + 1)::text, 3, '0') end, g % 50 from generate_series(1, 100000) g;
insert into cart_items (user_id, dish_id, qty)
  select 'u' || (3 * k + 1), 'D' || lpad(((k * 3 + i) % 3000 + 1)::text, 4, '0'), 1 + i
  from generate_series(0, 29999) k, generate_series(0, 2) i;
insert into confirmations (id, user_id, cart_version, items_hash, snapshot, total_inr, expires_at, used_at, order_id, created_at)
  select 'cnf_s' || g, 'u' || (1 + g % 100000), 1, md5(g::text), '{}'::jsonb, 300,
         now() - (g % 86400) * interval '1 minute' + interval '10 minutes',
         case when g <= 500000 then now() - (g % 86400) * interval '1 minute' + interval '1 minute' end,
         case when g <= 500000 then 'o' || g end,
         now() - (g % 86400) * interval '1 minute'
  from generate_series(1, 600000) g;
insert into orders (id, user_id, restaurant_id, restaurant_name, items, total_inr, address, eta_minutes, schedule, confirmation_id, placed_at)
  select 'o' || g, 'u' || (1 + g % 100000), 'R' || lpad(((g % 120) + 1)::text, 3, '0'), 'Restaurant',
         jsonb_build_array(jsonb_build_object('dishId', 'D' || lpad(((g % 3000) + 1)::text, 4, '0'), 'name', 'Dish', 'priceInr', 200, 'qty', 1, 'lineTotalInr', 200, 'vegType', 'veg', 'spiceLevel', 2, 'allergens', '[]'::jsonb, 'prepMinutes', 20)),
         200, '{"label":"centre","city":"Bengaluru","lat":12.97,"lng":77.59}'::jsonb, 35, '{}'::jsonb, 'cnf_s' || g,
         now() - (g % 86400) * interval '1 minute'
  from generate_series(1, 500000) g;
insert into orders (id, user_id, restaurant_id, restaurant_name, items, total_inr, address, eta_minutes, schedule, confirmation_id, placed_at)
  select 'heavy' || g, 'u1', 'R001', 'Restaurant', '[]'::jsonb, 200, '{}'::jsonb, 35, '{}'::jsonb, 'cnf_heavy' || g, now() - g * interval '1 hour'
  from generate_series(1, 10000) g;
insert into tool_calls (user_id, tool, args, ok, ms, client, created_at)
  select 'u' || (1 + g % 100000), (array['search_restaurants','get_menu','add_to_cart','view_cart','preview_order','place_order','track_order'])[1 + g % 7],
         '{}'::jsonb, g % 20 <> 0, 3 + g % 40, 'scale', now() - (g % 43200) * interval '1 minute'
  from generate_series(1, 2000000) g;
insert into rate_limits (key, window_start, count)
  select 'mcp:t' || g, date_trunc('minute', now()) - (g % 1440) * interval '1 minute', 1 from generate_series(1, 300000) g;
analyze;
select relname, n_live_tup from pg_stat_user_tables order by n_live_tup desc;
select pg_size_pretty(pg_database_size(current_database())) as db_size;
