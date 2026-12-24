import * as z from "zod";

import { authed } from "@/server/guard";
import { readJson } from "@/server/http";
import { originFromHeaders } from "@/server/public-site";
import { shareGroup, shareUrl } from "@/server/services/groups";

const ShareInput = z.strictObject({ revoke_only: z.boolean().optional() });

/** Host only. Gives a new link and kills the old one, or with revoke_only turns the link off. */
export const POST = authed(async ({ userId }, request) => {
  const input = ShareInput.parse(await readJson(request, {}));
  const { view, token } = await shareGroup(userId, { revokeOnly: input.revoke_only });
  return { group: view, ...(token ? { share_url: shareUrl(originFromHeaders(request.headers, request.url), token) } : {}) };
});
