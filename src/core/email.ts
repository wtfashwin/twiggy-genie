// Email rules shared by the server and the sign-up page. Pure, no imports.

/** Providers common in India. A domain close to one of these (but not equal) is probably a typo. */
export const KNOWN_EMAIL_PROVIDERS: readonly string[] = [
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "ymail.com", "rocketmail.com", "outlook.com", "outlook.in", "hotmail.com", "live.com", "msn.com",
  "icloud.com", "me.com", "rediffmail.com", "proton.me", "protonmail.com", "zoho.com", "zohomail.in", "aol.com", "mail.com", "gmx.com",
];

// RFC 5321 section 4.5.3.1: local part up to 64 characters, whole address up to 254.
export const EMAIL_LOCAL_MAX = 64;
export const EMAIL_MAX = 254;
/** Most letters a typo may be off by and still get a "Did you mean" hint. */
export const SUGGEST_MAX_DISTANCE = 2;
/** Providers this short get only 1 edit: two edits from "aol.com" is often a real, different domain (aim.com). */
export const SUGGEST_SHORT_PROVIDER = 8;

/** Real mail domains that sit one edit from a provider (email.com is one letter from gmail.com). Never hinted. */
export const REAL_NEAR_MISS_DOMAINS: readonly string[] = ["email.com", "mail.co", "aim.com"];

const KNOWN = new Set(KNOWN_EMAIL_PROVIDERS);
const REAL = new Set(REAL_NEAR_MISS_DOMAINS);
const LOCAL_CHARS = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^(?:xn--[a-z0-9-]{1,59}|[a-z]{2,63})$/;
const TLD_TYPOS: Readonly<Record<string, string>> = { con: "com", cmo: "com", om: "com", comm: "com" };

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * True when the (already normalised) address fits RFC 5321 limits: ASCII local part up to 64, whole address up to 254,
 * at least two dot-separated domain labels, a letter-only top level (so no IP literal). O(n) in the address length.
 */
export function isValidEmailSyntax(email: string): boolean {
  if (email.length > EMAIL_MAX) return false;
  const at = email.indexOf("@");
  if (at < 1 || at !== email.lastIndexOf("@")) return false;
  const local = email.slice(0, at);
  if (local.length > EMAIL_LOCAL_MAX || !LOCAL_CHARS.test(local) || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  const labels = email.slice(at + 1).split(".");
  return labels.length >= 2 && labels.every((l) => LABEL.test(l)) && TLD.test(labels[labels.length - 1]!);
}

/** Damerau-Levenshtein distance (adjacent swaps count as one edit). O(a.length * b.length) time, O(b.length) space. */
function distance(a: string, b: string): number {
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2]! + 1);
      row.push(d);
    }
    prev2 = prev;
    prev = row;
  }
  return prev[b.length]!;
}

/**
 * A corrected address when the domain looks like a typo of a known provider, otherwise undefined.
 * Time: the length filter keeps only providers within 2 characters of the domain's length, so each distance call
 * works on at most ~25 x 25 characters: O(P) for P providers (21), plus O(n) to read the address.
 */
export function suggestEmailFix(email: string): string | undefined {
  const normal = normalizeEmail(email);
  const at = normal.lastIndexOf("@");
  if (at < 1) return undefined;
  const domain = normal.slice(at + 1);
  if (KNOWN.has(domain) || REAL.has(domain)) return undefined;
  const dot = domain.lastIndexOf(".");
  const tldFix = dot > 0 ? TLD_TYPOS[domain.slice(dot + 1)] : undefined;
  const candidate = tldFix ? `${domain.slice(0, dot)}.${tldFix}` : domain;
  let best: string | undefined = KNOWN.has(candidate) ? candidate : undefined;
  let bestDistance = best ? 0 : SUGGEST_MAX_DISTANCE + 1;
  if (!best) {
    for (const provider of KNOWN_EMAIL_PROVIDERS) {
      if (Math.abs(provider.length - candidate.length) > SUGGEST_MAX_DISTANCE) continue;
      const d = distance(candidate, provider);
      if (d > (provider.length <= SUGGEST_SHORT_PROVIDER ? 1 : SUGGEST_MAX_DISTANCE)) continue;
      if (d < bestDistance) [best, bestDistance] = [provider, d];
    }
  }
  return best ? `${normal.slice(0, at)}@${best}` : undefined;
}
