# Start a group order

Share one cart with friends. Each friend adds their own dishes, and you place one order.

## In this article

- [Prerequisites](#prerequisites)
- [Steps](#steps)
- [Rules to know](#rules-to-know)

## Prerequisites

- A Twiggy account with a profile. See [Order food with Genie](order-food-with-genie.md).
- Friends who can sign in, or make accounts, on the same site.

## Steps

1. As the host, put a dish in your cart, for example with Genie in `/chat`.

   Expected result: your cart holds one restaurant's dishes.

2. Ask Genie to start a group order. (Over MCP, call `start_group_order`.)

   Expected result: you get a link to share. The link is shown once. If you lose it, ask for a new one with `share_group_order`.

3. Send the link to your friends.

   Expected result: each friend opens it at `/group/<code>`, signs in and joins. Over MCP, a friend calls `join_group_order` with the link or its code.

4. Each friend adds dishes to the shared cart.

   Expected result: a dish is added only if it is safe for the person who adds it. A friend with a peanut allergy cannot add a peanut dish. Your own allergy does not block a friend's dish.

5. As the host, ask for the summary and say yes.

   Expected result: one order is placed. Everyone goes back to their own cart.

6. To stop new people joining, ask Genie to turn the link off. Members stay.

   Expected result: a new person who opens the old link gets "not found".

## Rules to know

- The shared cart is the host's normal cart, so the summary, the confirmation id and the ₹2,000 check work as for any order.
- Only the host can preview and place. The order goes to the host's address.
- A group holds up to 6 people, host included (`GROUP_MAX_MEMBERS`). The link works for 120 minutes (`GROUP_LINK_TTL_MINUTES`).
- If the host leaves or the group runs out of time, friends' dishes leave the cart and the host keeps their own. If a friend leaves, their dishes come out of the cart.
- The link holds 256 random bits and only its hash is stored. Every wrong, old or replaced code gets the same "not found" answer.
- A friend's view of the cart checks their dishes against their own profile only.

## Next steps

- [MCP group tools](../reference/mcp-tools.md#group-order-tools)
- [Safety rules](../concepts/safety-rules.md#group-orders)
- [Configuration](../reference/configuration.md#group-orders)
