import { hash, verify, type Algorithm } from "@node-rs/argon2";
import { and, desc, eq, gt, ne, notInArray, sql } from "drizzle-orm";
import * as z from "zod";

import { MAX_BUDGET_INR, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/core/constants";
import { EMAIL_MAX, isValidEmailSyntax, normalizeEmail } from "@/core/email";
import { getConfig } from "@/server/config";
import { getDb, type Executor } from "@/server/db/client";
import { profiles, sessions, users } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { randomId, sha256Hex } from "@/server/ids";

import { AddressLineInput, keepLocation, LocationInput, resolveLocation } from "./location";
import { verifyApiToken } from "./tokens";
import { checkCustomAllergens, createUserWithProfile, EvalProfileInput, normalizeProfile, profileRow, unsetProfile } from "./users";

export const SESSION_COOKIE = "twiggy_session";

// Argon2id (enum value 2) with the library defaults: 19 MiB, 2 passes, 1 lane (the OWASP baseline).
const ARGON2 = { algorithm: 2 as Algorithm };
// Verified against when the email is unknown, so a login takes the same time either way.
let dummyHash: Promise<string> | undefined;

export interface Principal {
  userId: string;
  isEval: boolean;
  via: "session" | "token";
  tokenId?: string;
}

const isWholeBudget = (b: number | string | null | undefined) => {
  if (b === undefined || b === null || b === "") return true;
  const n = Number(b);
  return Number.isInteger(n) && n >= 1 && n <= MAX_BUDGET_INR;
};

export const ProfileInput = EvalProfileInput.extend({
  city: z.string().min(1, "Choose a city."),
  /** Unlike the lenient eval-token body, a person's budget is checked, never quietly changed. */
  budget: EvalProfileInput.shape.budget.refine(isWholeBudget, `Enter a whole number of rupees from 1 to ${MAX_BUDGET_INR}, or leave it empty for no limit.`),
  /** Defaults to the city centre. Only a point the user supplied is checked against the delivery area. */
  location: LocationInput.optional(),
  address_line: AddressLineInput.optional(),
});

/** Saving the profile page. Diet, allergies and city may be left out: what is saved then stays as it is. */
export const ProfileUpdateInput = ProfileInput.extend({ diet: ProfileInput.shape.diet.optional(), city: ProfileInput.shape.city.optional() }).strict();

/** Keys people often guess for the allergy list. The server has one: "allergens", for known and custom words together. */
const ALLERGY_KEY_GUESSES = new Set(["custom_allergens", "untracked_allergens", "allergies", "allergy"]);

/** Parses a profile save. An unknown key is refused by name, so a typo never silently saves nothing. */
export function parseProfileUpdate(body: unknown): z.infer<typeof ProfileUpdateInput> {
  const parsed = ProfileUpdateInput.safeParse(body);
  if (parsed.success) return parsed.data;
  const unknown = parsed.error.issues.flatMap((i) => (i.code === "unrecognized_keys" ? i.keys : []));
  const first = unknown[0];
  if (first === undefined) throw parsed.error;
  const allowed = Object.keys(ProfileUpdateInput.shape).join(", ");
  const advice = ALLERGY_KEY_GUESSES.has(first) ? 'Send your allergies, tracked and your own, together in "allergens".' : `Send only these fields: ${allowed}.`;
  throw new DomainError("INVALID_INPUT", `Unknown field "${first}". ${advice}`);
}

export const SignupInput = z.strictObject({
  // Trim and lower-case first, so " A@B.com " is the same address as "a@b.com".
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(EMAIL_MAX, "That email address is too long.")
    .refine(isValidEmailSyntax, "Enter a valid email address, like name@example.com."),
  password: z.string().min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`).max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`),
  name: z.string().trim().min(1, "Type a name, or leave it empty.").max(60, "Use a name of 60 characters or fewer.").optional(),
  /** Optional: food and place live on the profile page. Without it the account starts with no food restriction. */
  profile: ProfileInput.optional(),
});

export const LoginInput = z.strictObject({
  email: z.string().max(200, "Check your email address and try again."),
  password: z.string().max(PASSWORD_MAX_LENGTH, "Check your password and try again."),
});

export const ChangePasswordInput = z.strictObject({
  current_password: z.string().min(1, "Type your current password.").max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`),
  new_password: SignupInput.shape.password,
});

function isUniqueViolation(error: unknown): boolean {
  for (let e = error as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) if (e.code === "23505") return true;
  return false;
}

async function createSession(ex: Executor, userId: string): Promise<string> {
  const raw = randomId("ses", 40);
  await ex.insert(sessions).values({ idHash: sha256Hex(raw), userId, expiresAt: new Date(Date.now() + getConfig().sessionTtlMs) });
  return raw;
}

export async function signUp(input: z.infer<typeof SignupInput>): Promise<{ userId: string; session: string }> {
  const email = normalizeEmail(input.email);
  const profile = input.profile ? normalizeProfile(input.profile) : unsetProfile();
  if (input.profile) checkCustomAllergens(profile.untrackedAllergens);
  const db = await getDb();
  const userId = randomId("usr", 16);
  const passwordHash = await hash(input.password, ARGON2);
  const location = await resolveLocation(input.profile?.location ?? { source: "centre" }, profile.city, input.profile?.address_line);
  try {
    const session = await db.transaction(async (tx) => {
      await createUserWithProfile(tx, { id: userId, email, passwordHash, displayName: input.name }, profile, location, input.profile !== undefined);
      return createSession(tx, userId);
    });
    return { userId, session };
  } catch (error) {
    // The unique index on email is the only arbiter that survives two concurrent signups.
    if (isUniqueViolation(error)) throw new DomainError("INVALID_INPUT", "An account with this email already exists. Log in instead.");
    throw error;
  }
}

export async function logIn(input: z.infer<typeof LoginInput>): Promise<{ userId: string; session: string }> {
  const db = await getDb();
  const [user] = await db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, normalizeEmail(input.email)));
  dummyHash ??= hash("not-a-real-password", ARGON2);
  const ok = await verify(user?.passwordHash ?? (await dummyHash), input.password);
  if (!user?.passwordHash || !ok) throw new DomainError("UNAUTHORIZED", "Wrong email or password. Check both and try again, or sign up if you are new.");
  const session = await db.transaction(async (tx) => {
    const created = await createSession(tx, user.id);
    // Old sessions go first, so repeated logins cannot grow the table without bound. The new session is kept by id, not by sort position, so a timestamp tie cannot cost the user the login.
    const keep = tx.select({ id: sessions.idHash }).from(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.idHash, sha256Hex(created)))).orderBy(desc(sessions.createdAt)).limit(getConfig().sessionsMaxPerUser - 1);
    await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.idHash, sha256Hex(created)), notInArray(sessions.idHash, keep)));
    return created;
  });
  return { userId: user.id, session };
}

export async function logOut(rawSession: string | undefined): Promise<void> {
  if (!rawSession) return;
  const db = await getDb();
  await db.delete(sessions).where(eq(sessions.idHash, sha256Hex(rawSession)));
}

/**
 * Both Argon2 runs (about 50 ms each) happen before the transaction, so no lock is held during them.
 * The transaction is two statements by primary key and user index. The session in use survives.
 */
export async function changePassword(userId: string, currentSession: string | undefined, input: z.infer<typeof ChangePasswordInput>): Promise<void> {
  const db = await getDb();
  const [user] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId));
  // One message for every failure, so the answer never says whether the account has a password.
  if (!user?.passwordHash || !(await verify(user.passwordHash, input.current_password))) {
    throw new DomainError("WRONG_PASSWORD", "Current password is wrong. Type it again, with the same capital letters.");
  }
  if (input.new_password === input.current_password) throw new DomainError("INVALID_INPUT", "Choose a new password that is different from the current one.");
  const passwordHash = await hash(input.new_password, ARGON2);
  await db.transaction(async (tx) => {
    // Only the hash that was checked may be replaced: a second change made with the same current password finds it gone.
    const changed = await tx.update(users).set({ passwordHash }).where(and(eq(users.id, userId), eq(users.passwordHash, user.passwordHash!))).returning({ id: users.id });
    if (changed.length === 0) throw new DomainError("WRONG_PASSWORD", "Current password is wrong. Type it again, with the same capital letters.");
    const others = currentSession ? and(eq(sessions.userId, userId), ne(sessions.idHash, sha256Hex(currentSession))) : eq(sessions.userId, userId);
    await tx.delete(sessions).where(others);
  });
}

/** Deletes every session of the user. API tokens are separate credentials and stay valid. */
export async function logOutEverywhere(userId: string): Promise<void> {
  const db = await getDb();
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

export async function updateProfile(userId: string, input: z.infer<typeof ProfileUpdateInput>): Promise<void> {
  const db = await getDb();
  // Food counts as chosen when the save carries diet or allergies. A place-only save must not mark it.
  const foodSent = input.diet !== undefined || input.allergens !== undefined;
  // The row lock makes a concurrent save wait, so it never writes back a point this one just replaced.
  await db.transaction(async (tx) => {
    const [saved] = await tx.select().from(profiles).where(eq(profiles.userId, userId)).for("update");
    if (!saved) throw new DomainError("PROFILE_MISSING", "This account has no profile yet.", { hint: "Sign out and sign in again. If this stays, contact support." });
    // A save that leaves budget out keeps the saved one; only an explicit null (or empty) clears it.
    const budget = input.budget === undefined ? saved.budgetInr : input.budget;
    const next = normalizeProfile({ ...input, budget, city: input.city ?? saved.city, diet: input.diet ?? saved.diet ?? unsetProfile().diet });
    // Allergies are replaced only when the save carries them, so a diet-only save keeps the saved ones.
    const profile = input.allergens !== undefined ? next : { ...next, allergens: saved.allergens ?? [], untrackedAllergens: saved.untrackedAllergens ?? [] };
    if (input.allergens !== undefined) checkCustomAllergens(profile.untrackedAllergens);
    // Editing diet or budget must not move the saved point; a different city has no meaningful point, so it falls back to that city's centre.
    // An omitted address line always keeps the saved one.
    const location =
      !input.location && saved.city === profile.city
        ? keepLocation(saved, input.address_line)
        : await resolveLocation(input.location ?? { source: "centre" }, profile.city, input.address_line ?? saved.addressLine ?? undefined);
    await tx.update(profiles).set({ ...profileRow(userId, profile, location, foodSent), ...(foodSent ? { foodSetAt: sql<Date>`coalesce(${profiles.foodSetAt}, now())` } : {}) }).where(eq(profiles.userId, userId));
  });
}

export async function getAccount(userId: string): Promise<{ id: string; email: string | null; name: string | null; isEval: boolean }> {
  const db = await getDb();
  const [user] = await db
    .select({ id: users.id, email: users.email, name: users.displayName, isEval: users.isEval })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) throw new DomainError("UNAUTHORIZED", "Account not found. Log in again.");
  return user;
}

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return undefined; // a broken escape means no valid session, not a server error
      }
    }
  }
  return undefined;
}

// One place for the attributes: a cleared cookie must match the set one or the browser keeps the old cookie.
function cookieAttrs(maxAgeSeconds: number): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

export function sessionCookie(raw: string): string {
  return `${SESSION_COOKIE}=${raw}; ${cookieAttrs(Math.floor(getConfig().sessionTtlMs / 1000))}`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; ${cookieAttrs(0)}`;
}

/**
 * Cookie-authenticated writes must come from our own pages. SameSite=Lax already stops
 * cross-site POSTs in current browsers; this Origin check is the second lock.
 */
export function sameOrigin(request: Request): boolean {
  if (request.method === "GET" || request.method === "HEAD") return true;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (!origin) return site !== null;
  // x-forwarded-host is client-settable anywhere but behind Vercel's edge.
  const host = (process.env.VERCEL && request.headers.get("x-forwarded-host")) || request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** True when a browser says the request came from another site. A script that sends no origin headers is not a browser and passes. */
export function crossSiteBrowserRequest(request: Request): boolean {
  return (request.headers.has("origin") || request.headers.has("sec-fetch-site")) && !sameOrigin(request);
}

/** True when a session cookie came with a write that is not from our own pages, so the caller is not signed out; the request is refused. */
export function crossSiteWrite(request: Request): boolean {
  return !request.headers.get("authorization") && readCookie(request, SESSION_COOKIE) !== undefined && !sameOrigin(request);
}

/** Resolves the caller from a bearer token (scripts, evals) or the session cookie (web app). */
export async function authenticateRequest(request: Request): Promise<Principal | undefined> {
  const db = await getDb();
  const bearer = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
  if (bearer) {
    const verified = await verifyApiToken(bearer[1]!);
    if (!verified) return undefined;
    const [user] = await db.select({ isEval: users.isEval }).from(users).where(eq(users.id, verified.userId));
    if (!user) return undefined;
    return { userId: verified.userId, isEval: user.isEval, via: "token", tokenId: verified.tokenId };
  }
  const raw = readCookie(request, SESSION_COOKIE);
  if (!raw || !sameOrigin(request)) return undefined;
  const [row] = await db
    .select({ userId: sessions.userId, isEval: users.isEval })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.idHash, sha256Hex(raw)), gt(sessions.expiresAt, new Date())));
  return row ? { userId: row.userId, isEval: row.isEval, via: "session" } : undefined;
}
