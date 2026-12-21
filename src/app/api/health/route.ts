import { sql } from "drizzle-orm";
import { connection } from "next/server";

import { getDb } from "@/server/db/client";
import { json } from "@/server/http";
import { getCatalogue } from "@/server/services/catalogue";

/** Liveness and readiness for uptime checks: the database answers and the catalogue is loaded. */
export async function GET(): Promise<Response> {
  await connection(); // always run at request time, never prerendered
  try {
    await (await getDb()).execute(sql`select 1`);
    const cat = await getCatalogue();
    return json({ status: "ok", restaurants: cat.restaurants.size, dishes: cat.dishes.size });
  } catch (error) {
    console.error("health check failed", error);
    return json({ status: "error" }, 503);
  }
}
