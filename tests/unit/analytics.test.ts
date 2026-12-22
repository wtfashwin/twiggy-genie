import { describe, expect, it } from "vitest";

import { redactAnalyticsUrl } from "@/lib/analytics";

describe("analytics redaction", () => {
  const redact = (url: string) => redactAnalyticsUrl({ type: "pageview", url });

  it("drops the query string and the hash", () => {
    expect(redact("https://twiggy.example/chat?q=biryani&x=1#top")?.url).toBe("https://twiggy.example/chat");
  });

  it("replaces ids in paths", () => {
    expect(redact("https://twiggy.example/orders/ord_abc123?x=1")?.url).toBe("https://twiggy.example/orders/[id]");
    expect(redact("https://twiggy.example/orders/42/track")?.url).toBe("https://twiggy.example/orders/[id]/track");
    expect(redact("https://twiggy.example/u/usr_9f8e7d6c")?.url).toBe("https://twiggy.example/u/[id]");
  });

  it("leaves plain pages alone", () => {
    expect(redact("https://twiggy.example/signup")?.url).toBe("https://twiggy.example/signup");
    expect(redact("https://twiggy.example/")?.url).toBe("https://twiggy.example/");
  });
});
