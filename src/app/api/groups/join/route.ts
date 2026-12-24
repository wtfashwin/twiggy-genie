import * as z from "zod";

import { getConfig } from "@/server/config";
import { DomainError } from "@/server/errors";
import { authed } from "@/server/guard";
import { clientIp, readJson } from "@/server/http";
import { joinGroup } from "@/server/services/groups";
import { hitRateLimit } from "@/server/services/telemetry";

const JoinInput = z.strictObject({ code: z.string().min(1).max(300) });

/**
 * Joins with the code in the body, never the URL, so a link preview or prefetch cannot join anyone. Every attempt
 * counts against the caller and their address, wrong codes included.
 */
export const POST = authed(async ({ userId }, request) => {
  const input = JoinInput.parse(await readJson(request));
  const byIp = await hitRateLimit(`group-join-ip:${clientIp(request)}`, getConfig().rateLimits.groupJoinIp);
  if (!byIp.allowed) {
    throw new DomainError("RATE_LIMITED", "Too many group order attempts from this network. Wait a moment and try again.", { details: { retry_after_seconds: byIp.retryAfterSeconds } });
  }
  return { group: await joinGroup(userId, input.code) };
});
