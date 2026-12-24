import type { Allergen, Diet, GroupRole } from "./constants";
import { safeName } from "./sanitize";
import type { CartView } from "./schemas";

/** The exact shape of a group link token (`grp_` and 256 bits in base64url). Checked before any lookup, so a malformed code never reaches the database. */
export const GROUP_TOKEN_SHAPE = /^grp_[A-Za-z0-9_-]{43}$/;

/** Longest pasted text we will look at. A real link is about 80 characters. */
const MAX_CODE_INPUT = 300;

/** The token inside a pasted `/group/<token>` link or a bare code, or undefined when it is neither. */
export function parseGroupCode(input: string): string | undefined {
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_CODE_INPUT) return undefined;
  if (GROUP_TOKEN_SHAPE.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const token = /^\/group\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  return token !== undefined && GROUP_TOKEN_SHAPE.test(token) ? token : undefined;
}

/**
 * A member's name as other members and the model may see it. The name is user text, so it passes safeName,
 * which replaces (never trims) anything unsafe with a neutral label.
 */
export function memberName(displayName: string | null | undefined, role: GroupRole, position: number): string {
  return safeName(displayName ?? "", role === "host" ? "Host" : `Friend ${position}`);
}

export interface MemberSafety {
  userId: string;
  diet: Diet;
  allergens: readonly Allergen[];
  untracked: readonly string[];
}

/** Changes whenever a member joins, leaves or edits diet or allergens, so a confirmation made before the change can no longer place. */
export function groupFingerprintInput(members: readonly MemberSafety[]): unknown {
  return members
    .map((m) => [m.userId, m.diet, [...m.allergens].sort(), [...m.untracked].sort()] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * The cart as a member of the group sees it: the host's budget, limits and the reasons that mention them stay with
 * the host. `publicReconfirm` is the part of the second-confirmation text that names only the public threshold.
 */
export function redactForMember(view: CartView, publicReconfirm: readonly string[]): CartView {
  const redacted: CartView = { ...view, within_budget: true, constraints: {}, reconfirmation_needed_for: [...publicReconfirm] };
  delete redacted.budget_inr;
  return redacted;
}
