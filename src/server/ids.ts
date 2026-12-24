import { createHash, randomBytes } from "node:crypto";

// Crockford base32 without i, l, o, u: unambiguous when read aloud or copied by a model.
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** Random identifier with 5 bits of entropy per character, e.g. randomId("cnf", 24) → 120 bits. */
export function randomId(prefix: string, length = 16): string {
  let out = "";
  for (const byte of randomBytes(length)) out += ALPHABET[byte & 31];
  return `${prefix}_${out}`;
}

export function newApiToken(): string {
  return `twg_${randomBytes(32).toString("base64url")}`;
}

/** The secret in a group order link: 256 random bits. Only its hash is stored. */
export function newGroupToken(): string {
  return `grp_${randomBytes(32).toString("base64url")}`;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
