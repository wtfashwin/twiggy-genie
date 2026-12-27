import { afterEach, vi } from "vitest";

import { setEmailResolver } from "@/server/services/email-check";

// Route handlers run here without a Next.js request scope. connection() only marks a handler as
// request-time (never prerendered), which `pnpm build` verifies; outside a request it throws.
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => undefined }));

// Tests never use the network: every domain "has a mail server" unless a test installs its own resolver.
setEmailResolver({ resolveMx: async () => [{ exchange: "mx.test", priority: 10 }], resolve4: async () => [], resolve6: async () => [] });

// Files that run in a simulated browser unmount what they rendered, so one test never sees the next one's page.
if (typeof document !== "undefined") {
  const { cleanup } = await import("@testing-library/react");
  afterEach(cleanup);
}
