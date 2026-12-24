import { authed } from "@/server/guard";
import { currentGroup } from "@/server/services/groups";

export const GET = authed(async ({ userId }) => ({ group: (await currentGroup(userId)) ?? null }));
