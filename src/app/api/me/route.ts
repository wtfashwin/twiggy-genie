import { CITIES } from "@/core/constants";
import { CITY_CENTRE_ID, LOCALITIES } from "@/core/localities";
import { withPrincipal } from "@/server/guard";
import { errorResponse, json } from "@/server/http";
import { getAccount } from "@/server/services/auth";
import { getProfileView } from "@/server/services/orders";

/** The signed-in account, its profile, and the address presets the profile form offers. */
export async function GET(request: Request): Promise<Response> {
  return withPrincipal(request, async ({ userId }) => {
    try {
      const [account, profile] = await Promise.all([getAccount(userId), getProfileView(userId)]);
      const localities = Object.fromEntries(
        CITIES.map((city) => [city, [{ id: CITY_CENTRE_ID, label: "City centre" }, ...LOCALITIES[city].map(({ id, label }) => ({ id, label }))]]),
      );
      return json({ account, profile, localities });
    } catch (error) {
      return errorResponse(error);
    }
  });
}
