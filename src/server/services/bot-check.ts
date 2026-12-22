import { getConfig } from "@/server/config";
import { DomainError } from "@/server/errors";

/** The one call to BotID. Tests swap it with setBotChecker so they never reach Vercel. */
export type BotChecker = () => Promise<{ isBot: boolean }>;

// Basic level only: checkBotId() with no Deep Analysis options. Deep Analysis is paid and never used here.
// Loaded on first use, so Docker and local runs (check off) never load botid/server.
const vercelChecker: BotChecker = async () => (await import("botid/server")).checkBotId();
let checker: BotChecker = vercelChecker;

/** Tests only. Call with no argument to restore BotID. */
export function setBotChecker(next: BotChecker = vercelChecker): void {
  checker = next;
}

/**
 * Sign-up and login call this first, before any rate limit, so a bot never spends a real person's budget.
 * Only those two routes call it: /mcp, /api/eval/token, /api/health and cron must never be blocked.
 */
export async function assertNotBot(options: { enabled?: boolean; check?: BotChecker } = {}): Promise<void> {
  if (!(options.enabled ?? getConfig().botCheck)) return;
  let verdict: { isBot: boolean };
  try {
    verdict = await (options.check ?? checker)();
  } catch (error) {
    // Leave a trace so a broken or unreachable BotID is noticed. Reason only, nothing from the request.
    console.warn("bot check failed, letting the request through:", error instanceof Error ? error.message : "unknown error");
    // BotID is unreachable. Let the request through: the rate limits still apply, and a BotID outage must not lock people out.
    return;
  }
  if (verdict.isBot) throw new DomainError("BOT_DETECTED", "We could not confirm you are a person. Reload the page and try again.");
}
