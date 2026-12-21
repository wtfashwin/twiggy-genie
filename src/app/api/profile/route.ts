import { authed } from "@/server/guard";
import { readJson } from "@/server/http";
import { ProfileInput, updateProfile } from "@/server/services/auth";
import { getProfileView } from "@/server/services/orders";

export const GET = authed(async ({ userId }) => getProfileView(userId));

/** Web session only: an API token given to an AI client must not change the delivery address. */
export const PUT = authed(
  async ({ userId }, request) => {
    await updateProfile(userId, ProfileInput.parse(await readJson(request)));
    return getProfileView(userId);
  },
  { sessionOnly: true },
);
