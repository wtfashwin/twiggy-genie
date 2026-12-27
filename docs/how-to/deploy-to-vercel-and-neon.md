# Deploy to Vercel and Neon

Run Twiggy on Vercel with a Neon Postgres database.

## In this article

- [Prerequisites](#prerequisites)
- [Deploy](#deploy)
- [Check existing data before the first setup](#check-existing-data-before-the-first-setup)
- [The live deployment](#the-live-deployment)
- [Keep local and cloud databases in step](#keep-local-and-cloud-databases-in-step)

## Prerequisites

- A Vercel account and a Neon database (Neon Free works).
- Node 24 and pnpm on your computer.
- A key from one model provider. See [Configure AI models](configure-ai-models.md).

## Deploy

1. Import the GitHub repo in Vercel. The defaults for Next.js are right.

   Expected result: Vercel builds the project.

2. Add Neon to the project from the Vercel Marketplace (Storage).

   Expected result: Vercel adds `DATABASE_URL`. It must be the pooled connection string (the host contains `-pooler`). The integration also provides an unpooled one. Check the names under the project's environment variables. Put the database and the Vercel functions in the same region: every statement is a round trip.

3. Add the production variables in Vercel:

   - One model key. `MODEL_ID` is optional.
   - `EVAL_RUNNER_KEY`, which lets test users from `/api/eval/token` use Genie.
   - `CRON_SECRET`, which Vercel sends with the daily cleanup call.

   Make each secret with `openssl rand -hex 24`.

4. Set up the database once from your machine, as the database owner:

   ```bash
   DATABASE_URL=<unpooled URL> pnpm db:setup
   ```

   Expected result: the command migrates, seeds the catalogue, fills `profiles.h3_cell` for old rows and sets the statement timeout. Run it again after a schema change. Only PGlite migrates by itself. Neon and Docker need this command.

5. Deploy by pushing to `main`, then check it:

   ```bash
   pnpm smoke https://<domain>
   ```

   Expected result: only PASS lines. Then `GET /api/health` answers `"status":"ok"`.

6. Bot check: `BOT_CHECK` defaults to `auto`, which turns BotID on in Vercel, so nothing needs setting. Set `BOT_CHECK=off` only to switch it off. Behind any proxy other than Vercel, set `TRUST_PROXY=1`, or every visitor shares one rate-limit bucket.

7. Give graders the production domain, not a generated deployment URL. Vercel can put those behind a login (deployment protection).

## Check existing data before the first setup

Do this once, on a shared database that already has data. A database with migrations 0000 to 0002 gets the later migrations (0003 onward, including the group order tables) from `pnpm db:setup`. Each query must return no rows or 0.

Before migration 0003 (it stops on a bad row):

```sql
select lower(email), count(*) from users group by 1 having count(*) > 1;
select count(*) from profiles where diet not in ('veg','eggetarian','jain','nonveg');
```

Two emails that differ only in case would collide. There is no automatic fix for a bad diet.

Before migrations 0006 and 0007 (these add `NOT VALID` checks, so an old odd row does not stop them):

```sql
select count(*) from profiles where city not in ('Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune') or not (allergens <@ array['peanut','tree_nut','dairy','gluten','soy','egg','shellfish']::text[]);
select count(*) from restaurants where city not in ('Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune') or cuisine not in ('Biryani','Chinese','Desserts','Healthy','North Indian','Seafood','South Indian','Street Food');
select count(*) from dishes where veg_type not in ('veg','egg','nonveg') or not (allergens <@ array['peanut','tree_nut','dairy','gluten','soy','egg','shellfish']::text[]);
select user_id, dish_id, qty from cart_items where qty <= 0;
select id, total_inr, refund_inr from orders where total_inr < 0 or refund_inr < 0;
select id, total_inr from confirmations where total_inr < 0;
select id, price_inr from dishes where price_inr < 0;
select id from users where password_hash is not null and email is null;
```

New and changed rows are checked at once. Old rows are not scanned. After you fix any rows these queries find, check the old rows too:

```sql
ALTER TABLE <table> VALIDATE CONSTRAINT <name>;
```

The constraint names are in [Limits and errors](../reference/limits-and-errors.md#data-checks). The last query matches `users_password_needs_email_chk`. Test users from `/api/eval/token` have neither a password nor an email, so only a password without an email is refused.

## The live deployment

The live site is https://twig-brown.vercel.app. It runs on Vercel's Hobby plan with functions in Singapore (`sin1` in `vercel.json`), next to a Neon Free database in the same region. Neon on Vercel offers no Indian region. It costs nothing.

## Keep local and cloud databases in step

Develop and test against the local database (PGlite, or the Docker `db`). The cloud database has a monthly compute allowance, so touch it only on purpose.

- After a schema or catalogue change, run `pnpm db:setup` against the cloud once with the unpooled URL. Do not run it otherwise.
- `pnpm db:status` is read only. It prints, per database, the server version, the number of applied migrations, the restaurant and dish counts and a fingerprint of every catalogue row. With `COMPARE_DATABASE_URL` set, it ends with `IN SYNC` (exit 0) or `DIFFERENT` and what differs (exit 1). It never prints a URL.

  ```bash
  DATABASE_URL=<local URL> COMPARE_DATABASE_URL=<cloud URL> pnpm db:status
  ```

- A status check wakes a suspended Neon compute for a moment. Run it after a change, not on a timer.
- User accounts, carts and orders are never copied between local and cloud, on purpose. Only the catalogue is the same in both.

## Next steps

- [Configuration reference](../reference/configuration.md)
- [Run with Docker](run-with-docker.md)
- [Security and privacy](../reference/security-and-privacy.md)
