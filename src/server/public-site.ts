import { getConfig } from "./config";

/** The pages anyone, bots included, may open. robots.txt, sitemap.xml and /llms.txt all read this one list. */
export const PUBLIC_PATHS = ["/", "/login", "/signup", "/llms.txt"] as const;

/** Paths crawlers must stay out of: the API and every signed-in page. */
export const PRIVATE_PATHS = ["/api/", "/mcp", "/profile", "/chat", "/orders", "/connect"] as const;

/**
 * The public origin of a request, from its own headers. A proxy's forwarded host and scheme count only when
 * TRUST_PROXY is on; otherwise anyone could name the origin that robots.txt and the sitemap print.
 * Never a fixed host, so every deployment describes itself.
 */
export function originFromHeaders(headers: Headers, fallbackUrl?: string): string {
  const trust = getConfig().trustProxy;
  const host = (trust && headers.get("x-forwarded-host")?.split(",")[0]?.trim()) || headers.get("host");
  if (host && /^[a-z0-9.-]+(:\d+)?$/i.test(host)) {
    const proto = trust ? headers.get("x-forwarded-proto")?.split(",")[0]?.trim() : undefined;
    return `${proto === "http" || proto === "https" ? proto : "https"}://${host}`;
  }
  if (fallbackUrl) return new URL(fallbackUrl).origin;
  throw new Error("no host header on the request");
}
