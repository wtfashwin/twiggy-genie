import { connection } from "next/server";

import { getConfig } from "@/server/config";
import { safeEqual } from "@/server/guard";
import { errorResponse, json } from "@/server/http";
import { runCleanup } from "@/server/services/cleanup";

export const maxDuration = 60;

/** Daily retention job, scheduled in vercel.json. Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. */
export async function GET(request: Request): Promise<Response> {
  await connection(); // request time only, never prerendered at build
  const secret = getConfig().secrets.cronSecret;
  if (!secret || !safeEqual(request.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return json({ error: { code: "UNAUTHORIZED", message: "Cron secret required." } }, 401);
  }
  try {
    const started = Date.now();
    // Leave 10 seconds of the function's time limit for the response.
    return json({ deleted: await runCleanup(new Date(), started + (maxDuration - 10) * 1000), ms: Date.now() - started });
  } catch (error) {
    return errorResponse(error);
  }
}
