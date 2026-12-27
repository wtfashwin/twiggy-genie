import { beforeAll, describe, expect, it } from "vitest";

import { CITIES } from "@/core/constants";
import { updateProfile } from "@/server/services/auth";
import { addToCart } from "@/server/services/cart";
import { getCatalogue } from "@/server/services/catalogue";
import { createEvalUser, normalizeProfile } from "@/server/services/users";
import { placeOrder, previewOrder } from "@/server/services/checkout";
import { trackOrder } from "@/server/services/orders";

import { setupDb } from "./helpers";

const [homeCity] = CITIES;

beforeAll(async () => {
  await setupDb();
});

async function userWithDish(addressLine?: string) {
  const { userId } = await createEvalUser(normalizeProfile({ diet: "nonveg", city: homeCity }));
  if (addressLine) await updateProfile(userId, { address_line: addressLine });
  const cat = await getCatalogue();
  const dish = [...cat.dishes.values()].find((d) => cat.restaurants.get(d.restaurantId)!.city === homeCity && cat.restaurants.get(d.restaurantId)!.isOpen)!;
  await addToCart(userId, { dishId: dish.id, quantity: 1 });
  return userId;
}

describe("the delivery address on a placed order", () => {
  it("carries the flat or landmark the user typed", async () => {
    const line = "Flat 4B, Rose Apartments";
    const userId = await userWithDish(line);
    const preview = await previewOrder(userId);
    const placed = await placeOrder(userId, { confirmationId: preview.confirmation_id });
    expect(JSON.stringify(await trackOrder(userId, placed.order_id))).toContain(line);
  });

  it("has no line when the user typed none", async () => {
    const userId = await userWithDish();
    const preview = await previewOrder(userId);
    const placed = await placeOrder(userId, { confirmationId: preview.confirmation_id });
    const order = (await trackOrder(userId, placed.order_id)) as unknown as { deliver_to: Record<string, unknown> };
    expect(order.deliver_to).not.toHaveProperty("address_line");
  });
});
