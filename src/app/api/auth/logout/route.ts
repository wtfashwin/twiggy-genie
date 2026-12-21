import { errorResponse, json } from "@/server/http";
import { clearedSessionCookie, logOut, readCookie, SESSION_COOKIE } from "@/server/services/auth";

export async function POST(request: Request): Promise<Response> {
  try {
    await logOut(readCookie(request, SESSION_COOKIE));
    return json({ ok: true }, 200, { "set-cookie": clearedSessionCookie() });
  } catch (error) {
    return errorResponse(error);
  }
}
