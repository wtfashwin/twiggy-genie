// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace }, code: "" };
});
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, useParams: () => ({ code: nav.code }) }));
vi.mock("@/components/api", async (orig) => ({ ...(await orig<typeof import("@/components/api")>()), api: vi.fn() }));

import GroupPage, { metadata } from "@/app/group/[code]/page";
import { JoinGroup } from "@/app/group/[code]/join";
import { api } from "@/components/api";
import { joinProblem } from "@/components/group-join";

import { apiError, deferred, fakeApi, type Handler } from "./support/fake-api";
import { group, me } from "./support/fixtures";
import { routeExists } from "./support/routes";

const code = "SECRET-CODE";
function serve(account: Handler, join: Handler = () => ({ group: group() })) {
  vi.mocked(api).mockImplementation(fakeApi({ "GET /api/me": account, "POST /api/groups/join": join }) as never);
}
beforeEach(() => {
  vi.mocked(api).mockReset();
  nav.replace.mockClear();
  nav.code = code;
  window.history.pushState({}, "", `/group/${code}`);
});

const settle = () => act(async () => {});
const joinButton = () => screen.getByRole("button", { name: /^Join/ }) as HTMLButtonElement;
const mountJoin = async (ui: React.ReactElement = <JoinGroup />) => {
  render(ui);
  await settle();
};

describe("group page", () => {
  it("keeps the secret link out of search results and referrers", () => {
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
    expect(metadata.referrer).toBe("no-referrer");
  });

  it("renders the join screen", async () => {
    serve(() => me());
    await mountJoin(<GroupPage />);
    expect(screen.queryByRole("button")).not.toBeNull();
  });
});

describe("joining a group order", () => {
  it("a signed-out visitor is asked to log in or sign up and returns to this link afterwards", async () => {
    serve(() => {
      throw apiError(401, "UNAUTHENTICATED", "Sign in");
    });
    await mountJoin();
    const links = screen.getAllByRole("link");
    const hrefOf = (prefix: string) => links.find((l) => l.getAttribute("href")!.startsWith(prefix))!.getAttribute("href")!;
    for (const href of [hrefOf("/login"), hrefOf("/signup")]) {
      expect(href).toContain(encodeURIComponent(`/group/${code}`));
      expect(routeExists(href)).toBe(true);
    }
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers a retry when the account cannot be loaded", async () => {
    let calls = 0;
    serve(() => {
      if (calls++ === 0) throw new Error("offline");
      return me();
    });
    await mountJoin();
    expect((await screen.findByRole("alert")).textContent!.length).toBeGreaterThan(0);
    await userEvent.setup().click(screen.getByRole("button"));
    expect(screen.queryAllByRole("alert").map((a) => a.textContent).join("")).toBe("");
    expect(joinButton().disabled).toBe(false);
  });

  it("the join button waits until the account is known", () => {
    serve(() => new Promise(() => undefined));
    render(<JoinGroup />);
    expect(joinButton().disabled).toBe(true);
  });

  it("joining sends the code, says who you joined, and moves to the chat", async () => {
    const joined = group();
    serve(() => me(), () => ({ group: joined }));
    await mountJoin();
    await userEvent.setup().click(joinButton());
    const call = vi.mocked(api).mock.calls.find(([p]) => p === "/api/groups/join")!;
    expect(call[1]).toMatchObject({ method: "POST", body: { code } });
    const host = joined.members.find((m) => m.role === "host")!.name;
    const status = screen.getByRole("status").textContent!;
    expect(status).toContain(host);
    expect(status).toContain(String(joined.members.length));
    expect(routeExists(nav.replace.mock.calls[0]![0])).toBe(true);
    expect(joinButton().disabled).toBe(true);
  });

  it("while joining the button is busy", async () => {
    const wait = deferred<{ group: ReturnType<typeof group> }>();
    serve(() => me(), () => wait.promise);
    await mountJoin();
    await userEvent.setup().click(joinButton());
    expect(joinButton().getAttribute("aria-busy")).toBe("true");
    expect(joinButton().disabled).toBe(true);
    await act(async () => wait.resolve({ group: group() }));
  });

  it("a refused join shows the reason in an alert that takes focus, and the button works again", async () => {
    const failure = apiError(409, "GROUP_FULL", "ignored");
    serve(() => me(), () => {
      throw failure;
    });
    await mountJoin();
    await userEvent.setup().click(joinButton());
    const alert = (await screen.findByRole("alert"));
    expect(alert.textContent).toBe(joinProblem(failure));
    expect(document.activeElement).toBe(alert);
    expect(joinButton().disabled).toBe(false);
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
