import { Resolver } from "node:dns/promises";

import { suggestEmailFix } from "@/core/email";
import { getConfig } from "@/server/config";
import { DISPOSABLE_DOMAIN_LIST } from "@/server/data/disposable-domains";
import { DomainError } from "@/server/errors";

/** The three lookups the check needs. Tests pass a fake; production uses node:dns. */
export interface DnsResolver {
  resolveMx(domain: string): Promise<{ exchange: string; priority: number }[]>;
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
}

/** ok: can receive mail. no-mail: it cannot. unknown: DNS did not give a clear answer (timeout or server error). */
export type MailVerdict = "ok" | "no-mail" | "unknown";
export interface MailCheckOptions {
  timeoutMs: number;
  cacheTtlMs: number;
  cacheMax: number;
}

const DISPOSABLE = new Set(DISPOSABLE_DOMAIN_LIST);

/** True when the domain, or any parent of it, is on the list. O(labels) Set lookups, so O(1) for any real address. */
export function isDisposableDomain(domain: string): boolean {
  for (let d = domain; d.includes("."); d = d.slice(d.indexOf(".") + 1)) if (DISPOSABLE.has(d)) return true;
  return false;
}

// c-ares codes that mean the server answered: the name is missing or has no record of that type.
const DEFINITE_EMPTY = new Set(["ENODATA", "ENOTFOUND"]);
const isCode = (error: unknown, codes: Set<string>) => codes.has((error as { code?: string } | undefined)?.code ?? "");

class Unclear extends Error {}

/** The records, or [] when the server said there are none. Any other failure means "unclear". */
async function records<T>(lookup: Promise<T[]>): Promise<T[]> {
  try {
    return await lookup;
  } catch (error) {
    if (isCode(error, DEFINITE_EMPTY)) return [];
    throw new Unclear();
  }
}

/** RFC 5321 5.1: MX records first; with none, the domain's own address (A or AAAA) receives mail. RFC 7505: a lone null MX means "no mail". */
async function lookupMail(dns: DnsResolver, domain: string): Promise<boolean> {
  let mx: { exchange: string }[];
  try {
    mx = await dns.resolveMx(domain);
  } catch (error) {
    if (isCode(error, new Set(["ENOTFOUND"]))) return false; // the domain does not exist at all
    if (isCode(error, DEFINITE_EMPTY)) mx = [];
    else throw new Unclear();
  }
  if (mx.length > 0) return !(mx.length === 1 && (mx[0]!.exchange === "" || mx[0]!.exchange === "."));
  const [a, aaaa] = await Promise.all([records(dns.resolve4(domain)), records(dns.resolve6(domain))]);
  return a.length + aaaa.length > 0;
}

/**
 * Builds a checker with its own cache. Cache: a Map in insertion order holding at most cacheMax definite answers
 * for cacheTtlMs, oldest dropped first; get and set are O(1). Timeouts and server errors are never stored.
 */
export function makeEmailChecker(dns: DnsResolver, clock: () => number = Date.now) {
  const cache = new Map<string, { ok: boolean; expires: number }>();
  return async (domain: string, o: MailCheckOptions): Promise<MailVerdict> => {
    const hit = cache.get(domain);
    if (hit && hit.expires > clock()) return hit.ok ? "ok" : "no-mail";
    cache.delete(domain);
    let timer: NodeJS.Timeout | undefined;
    try {
      const ok = await Promise.race([
        lookupMail(dns, domain),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Unclear()), o.timeoutMs);
        }),
      ]);
      if (o.cacheTtlMs > 0) {
        if (cache.size >= o.cacheMax) cache.delete(cache.keys().next().value!);
        cache.set(domain, { ok, expires: clock() + o.cacheTtlMs });
      }
      return ok ? "ok" : "no-mail";
    } catch (error) {
      if (error instanceof Unclear) return "unknown";
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** node:dns with the same time limit as the race, so a give-up also closes the sockets. One try: the answer is not worth a retry. */
const systemResolver = (): DnsResolver => new Resolver({ timeout: getConfig().emailDns.timeoutMs, tries: 1 });
let check: ReturnType<typeof makeEmailChecker> | undefined;

/** Tests only: replaces the DNS lookups (and empties the cache). Call with no argument to restore node:dns. */
export function setEmailResolver(dns: DnsResolver = systemResolver()): void {
  check = makeEmailChecker(dns);
}

/** Sign-up gate. Throws INVALID_INPUT for a throwaway inbox or a domain that cannot receive mail. The address is already normalised and valid. */
export async function checkEmailDomain(email: string): Promise<void> {
  const domain = email.slice(email.lastIndexOf("@") + 1);
  const disposable = isDisposableDomain(domain);
  const suggestion = suggestEmailFix(email);
  if (disposable) {
    // A typo of a big provider (gmial.com) can sit on the disposable list: say "typo", not "temporary inbox".
    // DNS is not asked here, so the message makes no claim about the domain's mail server.
    if (suggestion) throw new DomainError("INVALID_INPUT", `${domain} looks like a typo. Did you mean ${suggestion}?`, { details: { domain, suggestion } });
    throw new DomainError("INVALID_INPUT", "Use an email address you keep. Temporary inboxes are not allowed.", { details: { domain } });
  }
  if ((await (check ??= makeEmailChecker(systemResolver()))(domain, getConfig().emailDns)) !== "no-mail") return;
  throw new DomainError("INVALID_INPUT", `We could not find a mail server for ${domain}. Check the spelling.${suggestion ? ` Did you mean ${suggestion}?` : ""}`, {
    details: suggestion ? { domain, suggestion } : { domain },
  });
}
