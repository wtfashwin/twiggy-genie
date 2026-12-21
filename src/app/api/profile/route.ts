import { withPrincipal } from "@/server/guard";
import { errorResponse, json, readJson } from "@/server/http";
import { ProfileInput, updateProfile } from "@/server/services/auth";
import { getProfileView } from "@/server/services/orders";

export async function GET(request: Request): Promise<Response> {
  return withPrincipal(request, async ({ userId }) => {
    try {
      return json(await getProfileView(userId));
    } catch (error) {
      return errorResponse(error);
    }
  });
}

export async function PUT(request: Request): Promise<Response> {
  return withPrincipal(request, async ({ userId }) => {
    try {
      await updateProfile(userId, ProfileInput.parse(await readJson(request)));
      return json(await getProfileView(userId));
    } catch (error) {
      return errorResponse(error);
    }
  });
}
