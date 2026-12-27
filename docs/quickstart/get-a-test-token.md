# Get a test token

Make a token you can use right away, with no email or password.

## Prerequisites

- A running Twiggy: the live site `https://twig-brown.vercel.app`, or your own at `http://localhost:3000`.
- `curl`.

## Steps

1. Point at the server:

   ```bash
   export TWIGGY_URL=https://twig-brown.vercel.app
   ```

   Expected result: no output.

2. Ask for a token with a food profile:

   ```bash
   curl -s -X POST "$TWIGGY_URL/api/eval/token" \
     -H 'content-type: application/json' \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
   ```

   Expected result: `{"token":"twg_..."}`.

3. Save the token:

   ```bash
   export TOKEN=twg_...
   ```

   Expected result: no output. Use this token in [Connect an AI assistant](connect-an-ai-assistant.md).

## What the fields mean

- Each call makes a new test user with that profile. The token works for 7 days.
- `diet` is `veg`, `jain`, `eggetarian` or `nonveg`.
- `allergens` can be `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg` or `shellfish`. Common words such as `peanuts` or `milk` also work.
- `city` is one of the 6 cities. `budget` (in rupees) is optional.

The full rules are in the [REST API reference](../reference/rest-api.md#test-token).

## Test a real account instead

For the web app, open https://twig-brown.vercel.app/signup. Use any email address you keep. The app checks that the domain can receive mail and refuses throwaway inboxes. The password needs 8 or more characters. Then set your diet and allergies on the profile page. To make a token for your own account, use the **Connect an AI** page (`/connect`).

## Next steps

- [Connect an AI assistant](connect-an-ai-assistant.md)
- [REST API reference](../reference/rest-api.md#test-token)
- [Order food with Genie](../tutorials/order-food-with-genie.md)
