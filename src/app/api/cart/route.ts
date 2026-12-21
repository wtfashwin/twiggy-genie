import { authed } from "@/server/guard";
import { clearCart, viewCart } from "@/server/services/cart";

export const GET = authed(async ({ userId }) => viewCart(userId));
export const DELETE = authed(async ({ userId }) => clearCart(userId));
