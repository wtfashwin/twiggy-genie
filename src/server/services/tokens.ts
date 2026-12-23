import { and, count, eq, gt, isNull, or } from "drizzle-orm";

import { runAfterResponse } from "@/server/background";
import { getConfig } from "@/server/config";
import { getDb, type Executor } from "@/server/db/client";
import { apiTokens, users } from "@/server/db/schema";
import { DomainError } from "@/server/errors";
import { newApiToken, randomId, sha256Hex } from "@/server/ids";

/** Verified tokens per server instance, oldest first (Map keeps insertion order), so eviction drops the oldest. */
const cache = new Map<string, { userId: string; tokenId: string; until: number }>();
/** `twg_` plus 32 random bytes in base64url, as newApiToken() makes them. */
const TOKEN_SHAPE = /^twg_[A-Za-z0-9_-]{43}$/;

export async function issueApiToken(ex: Executor, userId: string, label: string, ttlMs?: number): Promise<{ id: string; token: string }> {
  const token = newApiToken();
  const id = randomId("tok", 12);
  await ex.insert(apiTokens).values({
    id,
    userId,
    tokenHash: sha256Hex(token),
    label: label.slice(0, 60),
    prefix: token.slice(0, 10),
    expiresAt: ttlMs ? new Date(Date.now() + ttlMs) : null,
  });
  return { id, token };
}

/**
 * Resolves a raw bearer token to its user. Only the SHA-256 hash is stored and compared.
 * Results are cached per instance for TOKEN_CACHE_TTL_SECONDS (default 60), so a token revoked
 * on another instance stops working within that time. Revoking on this instance takes effect at once.
 */
export async function verifyApiToken(raw: string): Promise<{ userId: string; tokenId: string } | undefined> {
  if (!TOKEN_SHAPE.test(raw)) return undefined; // malformed tokens never reach the database
  const hash = sha256Hex(raw);
  const hit = cache.get(hash);
  if (hit && hit.until > Date.now()) return { userId: hit.userId, tokenId: hit.tokenId };
  const db = await getDb();
  const [row] = await db
    .select({ id: apiTokens.id, userId: apiTokens.userId, expiresAt: apiTokens.expiresAt })
    .from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, hash), isNull(apiTokens.revokedAt)));
  if (!row || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) {
    cache.delete(hash);
    return undefined;
  }
  const { ttlMs, maxEntries } = getConfig().tokenCache;
  if (ttlMs > 0) {
    cache.delete(hash);
    while (cache.size >= maxEntries) cache.delete(cache.keys().next().value!);
    cache.set(hash, { userId: row.userId, tokenId: row.id, until: Math.min(Date.now() + ttlMs, row.expiresAt?.getTime() ?? Infinity) });
  }
  // At most one write per token per cache period, and off the request path.
  runAfterResponse("token last_used_at", () => db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.id)));
  return { userId: row.userId, tokenId: row.id };
}

/** Tokens of this user that still work: not revoked and not expired. */
function liveTokensOf(userId: string) {
  return and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date())));
}

/**
 * Issues a token unless the user already holds the allowed number of live ones. The count and the insert
 * share one transaction behind a lock on the user row, so requests that arrive together cannot all pass the count.
 */
export async function issueApiTokenWithinCap(userId: string, label: string): Promise<{ id: string; token: string }> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(apiTokens).where(liveTokensOf(userId));
    const max = getConfig().apiTokensMaxActive;
    if (n >= max) throw new DomainError("INVALID_INPUT", `You already have ${max} active tokens. Revoke one you no longer use, then try again.`);
    return issueApiToken(tx, userId, label);
  });
}

export async function listApiTokens(userId: string) {
  const db = await getDb();
  return db
    .select({
      id: apiTokens.id,
      label: apiTokens.label,
      prefix: apiTokens.prefix,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      expiresAt: apiTokens.expiresAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .where(liveTokensOf(userId));
}

export async function revokeApiToken(userId: string, tokenId: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id });
  for (const [hash, entry] of cache) if (entry.tokenId === tokenId) cache.delete(hash);
  return rows.length > 0;
}
