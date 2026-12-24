import { authed } from "@/server/guard";
import { leaveGroup } from "@/server/services/groups";

/** A member leaves and takes their dishes out. The host's call closes the group for everyone. */
export const POST = authed(async ({ userId }) => {
  await leaveGroup(userId);
  return { group: null };
});
