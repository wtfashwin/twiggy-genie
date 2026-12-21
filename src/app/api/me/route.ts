import { CITIES } from "@/core/constants";
import { CITY_CENTRE_ID, LOCALITIES } from "@/core/localities";
import { authed } from "@/server/guard";
import { getAccount } from "@/server/services/auth";
import { getProfileView } from "@/server/services/orders";

const LOCALITY_OPTIONS = Object.fromEntries(
  CITIES.map((city) => [city, [{ id: CITY_CENTRE_ID, label: "City centre" }, ...LOCALITIES[city].map(({ id, label }) => ({ id, label }))]]),
);

/** The signed-in account, its profile, and the address presets the profile form offers. */
export const GET = authed(async ({ userId }) => {
  const [account, profile] = await Promise.all([getAccount(userId), getProfileView(userId)]);
  return { account, profile, localities: LOCALITY_OPTIONS };
});
