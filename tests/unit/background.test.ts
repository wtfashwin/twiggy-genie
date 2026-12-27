import { afterEach, describe, expect, it, vi } from "vitest";

const scheduled = vi.hoisted(() => ({ after: vi.fn() }));
vi.mock("next/server", () => ({ after: scheduled.after }));

import { runAfterResponse } from "@/server/background";

afterEach(() => {
  vi.restoreAllMocks();
  scheduled.after.mockReset();
});

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("runAfterResponse inside a request", () => {
  it("hands the work to Next.js and does not start it itself", async () => {
    scheduled.after.mockImplementation(() => undefined);
    const task = vi.fn(async () => undefined);
    runAfterResponse("job", task);
    expect(task).not.toHaveBeenCalled();
    const [run] = scheduled.after.mock.calls[0] as [() => Promise<unknown>];
    await run();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("logs a failing task under its label instead of throwing", async () => {
    scheduled.after.mockImplementation(() => undefined);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const cause = new Error("boom");
    runAfterResponse("welcome mail", async () => Promise.reject(cause));
    const [run] = scheduled.after.mock.calls[0] as [() => Promise<unknown>];
    await expect(run()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith("welcome mail failed", cause);
  });
});

describe("runAfterResponse outside a request", () => {
  it("starts the work at once when Next.js has no request to attach it to", async () => {
    scheduled.after.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope");
    });
    const task = vi.fn(async () => undefined);
    runAfterResponse("job", task);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("logs a failure of that work and never throws", async () => {
    scheduled.after.mockImplementation(() => {
      throw new Error("outside a request scope");
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const cause = new Error("smtp down");
    expect(() => runAfterResponse("welcome mail", () => Promise.reject(cause))).not.toThrow();
    await settle();
    expect(log).toHaveBeenCalledWith("welcome mail failed", cause);
  });
});
