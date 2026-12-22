import { hash, verify, type Algorithm } from "@node-rs/argon2";
import { and, eq, gt } from "drizzle-orm";
import * as z from "zod";

import type { City } from "@/core/constants";
import { CITY_CENTRE_ID, LOCALITIES } from "@/core/localities";
import { getConfig } from "@/server/config";
import { getDb, type Executor } from "@/server/db/client";
import { carts, profiles, sessions, users } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { randomId, sha256Hex } from "@/server/ids";

import { getCatalogue } from "./catalogue";
import { verifyApiToken } from "./tokens";
import { EvalProfileInput, normalizeProfile, type NormalizedProfile } from "./users";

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

export const ProfileInput = EvalProfileInput.extend({
  city: z.string().min(1),
  locality: z.string().max(60).optional(),
});

export const SignupInput = z.object({
  email: z.email().max(200),
  password: z.string().min(8, "Use at least 8 characters").max(200),
  name: z.string().trim().min(1).max(60).optional(),
  profile: ProfileInput,
});

export const LoginInput = z.object({ email: z.string().max(200), password: z.string().max(200) });

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The delivery address for a profile: a locality preset, or the city centre. */
export async function resolveAddress(city: City, localityId?: string): Promise<{ label: string; lat: number; lng: number }> {
  const preset = LOCALITIES[city].find((l) => l.id === localityId);
  if (preset) return { label: `${preset.label}, ${city}`, lat: preset.lat, lng: preset.lng };
  if (localityId && localityId !== CITY_CENTRE_ID) {
    throw new DomainError("INVALID_INPUT", `Unknown locality "${localityId}" for ${city}.`, {
      hint: `Use one of: ${[CITY_CENTRE_ID, ...LOCALITIES[city].map((l) => l.id)].join(", ")}.`,
    });
  }
  const centre = (await getCatalogue()).centroids.get(city)!;
  return { label: `${city} city centre`, lat: centre.lat, lng: centre.lng };
}

/** The label reaches preview text for the model, so keep it one short printable line. */
export function cleanLabel(label: string): string {
  const clean = label.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim();
  // Count code points so the cut never splits a surrogate pair.
  return Array.from(clean).slice(0, 80).join("");
}

function isUniqueViolation(error: unknown): boolean {
  for (let e = error as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) if (e.code === "23505") return true;
  return false;
}

async function profileRow(userId: string, profile: NormalizedProfile, localityId?: string) {
  const address = await resolveAddress(profile.city, localityId);
  return {
    userId,
    diet: profile.diet,
    allergens: profile.allergens,
    untrackedAllergens: profile.untrackedAllergens,
    budgetInr: profile.budgetInr,
    city: profile.city,
    addressLabel: cleanLabel(address.label),
    lat: address.lat,
    lng: address.lng,
    updatedAt: new Date(),
  };
}

async function createSession(ex: Executor, userId: string): Promise<string> {
  const raw = randomId("ses", 40);
  await ex.insert(sessions).values({ idHash: sha256Hex(raw), userId, expiresAt: new Date(Date.now() + getConfig().sessionTtlMs) });
  return raw;
}

export async function signUp(input: z.infer<typeof SignupInput>): Promise<{ userId: string; session: string }> {
  const email = normalizeEmail(input.email);
  const profile = normalizeProfile(input.profile);
  const db = await getDb();
  const userId = randomId("usr", 16);
  const passwordHash = await hash(input.password, ARGON2);
  const row = await profileRow(userId, profile, input.profile.locality);
  try {
    const session = await db.transaction(async (tx) => {
      await tx.insert(users).values({ id: userId, email, passwordHash, displayName: input.name ?? null });
      await tx.insert(profiles).values(row);
      await tx.insert(carts).values({ userId });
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
  if (!user?.passwordHash || !ok) throw new DomainError("UNAUTHORIZED", "Wrong email or password.");
  return { userId: user.id, session: await createSession(db, user.id) };
}

export async function logOut(rawSession: string | undefined): Promise<void> {
  if (!rawSession) return;
  const db = await getDb();
  await db.delete(sessions).where(eq(sessions.idHash, sha256Hex(rawSession)));
}

export async function updateProfile(userId: string, input: z.infer<typeof ProfileInput>): Promise<void> {
  const profile = normalizeProfile(input);
  const row = await profileRow(userId, profile, input.locality);
  const db = await getDb();
  await db.update(profiles).set(row).where(eq(profiles.userId, userId));
}

export async function getAccount(userId: string): Promise<{ id: string; email: string | null; name: string | null; isEval: boolean }> {
  const db = await getDb();
  const [user] = await db
    .select({ id: users.id, email: users.email, name: users.displayName, isEval: users.isEval })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) throw new DomainError("UNAUTHORIZED", "Account not found.");
  return user;
}

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

export function sessionCookie(raw: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${raw}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(getConfig().sessionTtlMs / 1000)}${secure}`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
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
