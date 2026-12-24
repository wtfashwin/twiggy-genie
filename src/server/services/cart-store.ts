import { asc, eq, sql } from "drizzle-orm";

import type { Executor, Tx } from "@/server/db/client";
import { cartItems, carts } from "@/server/db/schema";

import type { CartRow } from "./context";

export type CartItemRow = typeof cartItems.$inferSelect;

/**
 * Locks the user's cart row for the rest of the transaction, so cart writes serialize. Signup creates the row,
 * so this is one SELECT ... FOR UPDATE, which writes no new row version; the insert only covers a missing row.
 * Call it before loadUserContext, so the context is read after the lock and cannot be stale.
 */
export async function lockCart(tx: Tx, userId: string): Promise<CartRow> {
  const lock = () => tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
  const [row] = await lock();
  if (row) return row;
  await tx.insert(carts).values({ userId }).onConflictDoNothing();
  return (await lock())[0]!;
}

export async function readItems(ex: Executor, userId: string): Promise<CartItemRow[]> {
  return ex.select().from(cartItems).where(eq(cartItems.userId, userId)).orderBy(asc(cartItems.addedAt), asc(cartItems.dishId));
}

/** Records a change: a new version voids any open confirmation. `restaurantId: null` when the cart emptied. */
export async function bump(tx: Tx, userId: string, patch: Partial<Pick<CartRow, "restaurantId" | "constraints">> = {}): Promise<void> {
  await tx
    .update(carts)
    .set({ ...patch, version: sql`${carts.version} + 1`, updatedAt: new Date() })
    .where(eq(carts.userId, userId));
}
