import { vi } from "vitest";

// Route handlers run here without a Next.js request scope. connection() only marks a handler as
// request-time (never prerendered), which `pnpm build` verifies; outside a request it throws.
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => undefined }));
