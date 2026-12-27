import { ApiError } from "./api";
import { suggestEmailFix } from "@/core/email";
import type { City } from "@/core/constants";
import { CITIES } from "@/core/constants";

/** Shown when a form request fails without a message of its own. */
export const FALLBACK_ERRORS = {
  login: "Login failed",
  createToken: "Could not create a token",
  revokeToken: "Could not revoke the token",
} as const;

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

export const EMAIL_HELP = "That email does not look right. Check it, like name@example.com.";

/**
 * Plain words for a rejected form. The server joins zod problems as "field: message; field: message"
 * (src/server/http.ts); the person needs the message, not the field name. Anything else is shown as sent.
 */
export function formProblem(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  if (!(error instanceof ApiError) || error.code !== "INVALID_INPUT") return error.message || fallback;
  const parts = error.message.split("; ");
  if (parts.some((p) => p.startsWith("email: "))) return EMAIL_HELP;
  return parts.map((p) => p.replace(/^[a-z_.]+: /, "").replace(/(?<![.?!])$/, ".")).join(" ");
}

/**
 * The fix to offer before a sign-up goes out, or nothing. Asked on submit, not on leaving the field,
 * so the page never shifts under a finger about to tap the button. Once the fix is on screen, the next submit goes through.
 */
export function holdForEmailFix(email: string, shown: string | undefined): string | undefined {
  return shown ? undefined : suggestEmailFix(email);
}
