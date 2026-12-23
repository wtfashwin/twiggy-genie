import { eq, sql } from "drizzle-orm";

import { getDb, type Executor } from "@/server/db/client";
import { soldOutDishes } from "@/server/db/schema";
import { DomainError } from "@/server/errors";

import { getCatalogue } from "./catalogue";

/**
 * Which of these dishes are sold out, in one query with the ids as one array parameter (`= any($1)`), however many there are. Stock lives only in the database, never in the catalogue
 * cache, because it changes while the server runs and an order must see the latest state.
 */
export async function soldOutAmong(ex: Executor, dishIds: readonly string[]): Promise<Set<string>> {
  if (dishIds.length === 0) return new Set();
  const rows = await ex.select({ dishId: soldOutDishes.dishId }).from(soldOutDishes).where(sql`${soldOutDishes.dishId} = any(${sql.param([...dishIds])})`);
  return new Set(rows.map((r) => r.dishId));
}

export interface StockState {
  dish_id: string;
  sold_out: boolean;
  since?: string;
  note?: string;
}

/** Marks a dish sold out (keeping the first time it ran out, and the earlier note unless a new one is given) or back in stock. The catalogue itself is never edited. */
export async function setDishStock(input: { dishId: string; soldOut: boolean; note?: string }): Promise<StockState> {
  const id = input.dishId.trim().toUpperCase();
  if (!(await getCatalogue()).dishes.has(id)) throw new DomainError("DISH_NOT_FOUND", `No dish has the id "${input.dishId}".`);
  const db = await getDb();
  if (!input.soldOut) {
    await db.delete(soldOutDishes).where(eq(soldOutDishes.dishId, id));
    return { dish_id: id, sold_out: false };
  }
  const note = input.note ?? null;
  const [row] = await db
    .insert(soldOutDishes)
    .values({ dishId: id, note })
    .onConflictDoUpdate({ target: soldOutDishes.dishId, set: { note: sql`coalesce(excluded.note, ${soldOutDishes.note})` } })
    .returning();
  return { dish_id: id, sold_out: true, since: row!.since.toISOString(), ...(row!.note ? { note: row!.note } : {}) };
}
