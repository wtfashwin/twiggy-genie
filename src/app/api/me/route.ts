import { authed } from "@/server/guard";
import { getAccount } from "@/server/services/auth";
import { getProfileView } from "@/server/services/orders";

/** The signed-in account and its profile. */
export const GET = authed(async ({ userId }) => {
  const [account, profile] = await Promise.all([getAccount(userId), getProfileView(userId)]);
  return { account, profile };
});
