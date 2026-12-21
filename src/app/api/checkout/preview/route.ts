import { authed } from "@/server/guard";
import { previewOrder } from "@/server/services/checkout";

export const POST = authed(async ({ userId }) => previewOrder(userId));
