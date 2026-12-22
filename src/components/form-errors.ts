import { ApiError } from "./api";
import type { City } from "@/core/constants";
import { CITIES } from "@/core/constants";

/** The server answers a duplicate sign-up with INVALID_INPUT and this text (src/server/services/auth.ts). */
export function isEmailTaken(error: unknown): boolean {
  return error instanceof ApiError && error.code === "INVALID_INPUT" && error.message.startsWith("An account with this email already exists");
}

/** The nearest served city from a 422 OUT_OF_DELIVERY_AREA, so one tap can switch to its centre. */
export function outOfAreaCity(error: unknown): City | undefined {
  if (!(error instanceof ApiError) || error.code !== "OUT_OF_DELIVERY_AREA") return undefined;
  return CITIES.find((c) => c === error.details.nearest_city);
}

export function loginHref(email: string): string {
  return email ? `/login?email=${encodeURIComponent(email)}` : "/login";
}
