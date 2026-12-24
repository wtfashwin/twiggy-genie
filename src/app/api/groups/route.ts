import * as z from "zod";

import { GROUP_MEMBERS_MAX, GROUP_MEMBERS_MIN } from "@/core/constants";
import { authed } from "@/server/guard";
import { json, readJson } from "@/server/http";
import { originFromHeaders } from "@/server/public-site";
import { shareUrl, startGroup } from "@/server/services/groups";

const StartInput = z.strictObject({
  max_members: z.number().int().min(GROUP_MEMBERS_MIN).max(GROUP_MEMBERS_MAX).optional(),
  ttl_minutes: z.number().int().min(1).max(1_440).optional(),
});

/** Starts a group order around the caller's cart. The link is in the response once and cannot be read again. */
export const POST = authed(async ({ userId }, request) => {
  const input = StartInput.parse(await readJson(request, {}));
  const { view, token } = await startGroup(userId, { maxMembers: input.max_members, ttlMinutes: input.ttl_minutes });
  return json({ group: view, share_url: shareUrl(originFromHeaders(request.headers, request.url), token) }, 201);
});
