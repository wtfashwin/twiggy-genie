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

  it("replaces short prefixed ids and survives bad percent escapes", () => {
    expect(redact("https://twiggy.example/orders/ord_abc")?.url).toBe("https://twiggy.example/orders/[id]");
    expect(redact("https://twiggy.example/orders/ORD_ABC")?.url).toBe("https://twiggy.example/orders/[id]");
    expect(() => redact("https://twiggy.example/%")).not.toThrow();
    expect(() => redact("https://twiggy.example/a%zz")).not.toThrow();
  });

  it("never sends a group order link's secret", () => {
    const token = `grp_${"Ab-_9".repeat(8)}xyz`;
    expect(redact(`https://twiggy.example/group/${token}?x=1`)?.url).toBe("https://twiggy.example/group/[id]");
    expect(redact(`https://twiggy.example/login?next=%2Fgroup%2F${token}`)?.url).toBe("https://twiggy.example/login");
  });

  it("leaves plain pages alone", () => {
    expect(redact("https://twiggy.example/signup")?.url).toBe("https://twiggy.example/signup");
    expect(redact("https://twiggy.example/")?.url).toBe("https://twiggy.example/");
  });
});
