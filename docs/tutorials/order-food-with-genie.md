# Order food with Genie

Order a safe dish from start to finish in Twiggy's chat page.

## In this article

- [Prerequisites](#prerequisites)
- [Steps](#steps)
- [What to try next](#what-to-try-next)

## Prerequisites

- A Twiggy site with Genie on: https://twig-brown.vercel.app, or your own from [Run locally](../quickstart/run-locally.md).
- Chrome, if you want voice.

## Steps

1. Open `/signup` and make an account with your name (optional), email and password.

   Expected result: you land on `/profile?welcome=1`.

2. Set your food rules: diet, allergies, a default budget and your delivery place. You can use the city centre, your browser's GPS (asked only when you tap the button), pasted coordinates, or a place search.

   Expected result: the profile saves. Until you save a diet or allergies, the app says food is not set and applies no restriction.

3. Open `/chat` and write what you want, for example: "something spicy under ₹300".

   Expected result: Genie searches, adds the best match, and shows a summary with the total and delivery time. Each tool call shows in the chat, and the cart panel updates. "Best" means it fits every limit you gave, then has the highest rating, then the lowest price.

4. Change your mind if you like: "make it two", or "remove the naan".

   Expected result: the cart updates and Genie shows a new summary. An older summary loses its buttons.

5. Say "yes" to the summary.

   Expected result: the order is placed. Only code places it, after your plain yes. "Yes but make it two" is not a plain yes and goes to Genie as an edit.

6. Watch the order move.

   Expected result: status updates appear in the chat without a refresh: `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`. One simulated minute is 6 real seconds, so a 40-minute delivery takes about 4 minutes.

## What to try next

- **A big order.** Ask for 10 paneer biryanis (₹2,280). Because the total is above ₹2,000, Genie asks a second time for the exact amount before it places the order.
- **Cancel.** Say "cancel my order". Genie asks "Cancel order ...? Reply yes to cancel." A plain yes cancels it. You get a full refund before cooking starts and half while cooking.
- **Your usual.** After a few orders, ask for "my usual".
- **Hinglish.** Write "haan" or "theek hai" instead of yes.
- **Other choices.** Under a one-dish summary, tap "Pick this instead" to swap in another dish without asking Genie again.

## Next steps

- [Start a group order](start-a-group-order.md)
- [Confirmation flow](../concepts/confirmation-flow.md)
- [Safety rules](../concepts/safety-rules.md)
