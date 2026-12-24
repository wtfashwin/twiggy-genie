import { getConfig, onVercel } from "./config";

/** The pages anyone, bots included, may open. robots.txt, sitemap.xml and /llms.txt all read this one list. */
export const PUBLIC_PATHS = ["/", "/login", "/signup", "/llms.txt"] as const;

/** Paths crawlers must stay out of: the API and every signed-in page. */
export const PRIVATE_PATHS = ["/api/", "/mcp", "/profile", "/chat", "/orders", "/connect", "/group/"] as const;

/** True for the machine's own addresses, which have no certificate and so are served over plain http. */
const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])(:\d+)?$/i;
const HOST = /^([a-z0-9.-]+|\[[0-9a-f:]+\])(:\d+)?$/i;
const first = (value: string | null) => value?.split(",")[0]?.trim();

/**
 * The public origin of a request. In order: PUBLIC_URL when set; the forwarded host and scheme where we trust
 * the proxy that sets them (always on Vercel, else only with TRUST_PROXY=1, since anyone can send them);
 * otherwise the Host header, http for loopback and https for any other host. Never a fixed host.
 */
export function originFromHeaders(headers: Headers, fallbackUrl?: string): string {
  const config = getConfig();
  if (config.publicUrl) return config.publicUrl;
  const trust = onVercel() || config.trustProxy;
  const host = (trust && first(headers.get("x-forwarded-host"))) || headers.get("host");
  if (host && HOST.test(host)) {
    const proto = trust ? first(headers.get("x-forwarded-proto")) : undefined;
    return `${proto === "http" || proto === "https" ? proto : LOOPBACK.test(host) ? "http" : "https"}://${host}`;
  }
  if (fallbackUrl) return new URL(fallbackUrl).origin;
  throw new Error("no host header on the request");
}
