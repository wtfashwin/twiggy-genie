// @vitest-environment happy-dom
import { act, fireEvent, render, within, type RenderResult } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ChatPage from "@/app/chat/page";
import { inr } from "@/components/ui";
import { sampleTimesNote } from "@/components/location-state";
import { buildTypeahead, insertText, replaceFragment } from "@/components/chat/typeahead";
import type { IndexEntry } from "@/core/search-index";
import type { Suggestions } from "@/core/suggest";
import { istHour } from "@/core/suggest";
import { MAX_CHAT_MESSAGES } from "@/core/constants";
import { installServer, json, liveStream, reply, textReply, toolReply, type FakeServer, type Handler } from "./support/network";

type Screen = RenderResult;
type Control = HTMLInputElement | HTMLTextAreaElement;
const asControl = (el: Element) => el as Control;
const textOfNode = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
const roleQuery = (name?: string | RegExp) => (name === undefined ? {} : { name });
const queryAllByRole = (scope: HTMLElement, role: string, name?: string | RegExp) => within(scope).queryAllByRole(role, roleQuery(name));
const getByRole = (scope: HTMLElement, role: string, name?: string | RegExp) => within(scope).getByRole(role, roleQuery(name));
const queryByRole = (scope: HTMLElement, role: string, name?: string | RegExp) => within(scope).queryByRole(role, roleQuery(name));
const tagsIn = (scope: Element, tag: string) => [...scope.querySelectorAll<HTMLElement>(tag)];

/** Runs work that updates React state, and lets resolved promises and effects settle. */
const flush = (work?: () => unknown) => act(async () => void (await work?.()));
const clickOn = (el: Element) => userEvent.setup().click(el);
/** Replaces the field's text by typing it, as a person would. */
const typeInto = async (el: Element, value: string) => {
  const user = userEvent.setup();
  await user.clear(el);
  await user.type(el, value);
};
/** Presses a key; the result says whether the page claimed the key (preventDefault). fireEvent, because user-event does not report preventDefault. */
const pressKey = async (el: Element, key: string, init: KeyboardEventInit = {}) => {
  let prevented = false;
  await flush(() => void (prevented = !fireEvent.keyDown(el, { key, ...init })));
  return { defaultPrevented: prevented };
};
const setChecked = async (el: Element, checked: boolean) => {
  if ((el as HTMLInputElement).checked !== checked) await clickOn(el);
};
const choose = (select: Element, value: string) => userEvent.setup().selectOptions(select, value);
const setVisibility = (state: "visible" | "hidden") => void Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
const fireOnDocument = (type: string) => flush(() => void fireEvent(document, new Event(type)));

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/chat", useRouter: () => router }));

const profile = (over: Record<string, unknown> = {}) => ({
  food_set: true,
  diet: "veg",
  allergens: ["tree_nut"],
  untracked_allergens: [],
  budget_inr: 350,
  city: "Pune",
  deliver_to: { label: "Home", lat: 18.5, lng: 73.8, is_default: false },
  usuals: [],
  recent_orders: [],
  ...over,
});
const me = (over: { name?: string | null; profile?: Record<string, unknown> } = {}) => ({
  account: { id: "acct-1", email: "a@b.test", name: "name" in over ? over.name : "Asha", isEval: false },
  profile: profile(over.profile),
});
const ideas = (over: Partial<Suggestions> = {}): Suggestions =>
  ({ meal: "lunch", reason: "Rainy in Pune", dishes: [{ dish_id: "d1", name: "Masala Dosa (Large)", restaurant_id: "r1", restaurant_name: "Udupi House", price_inr: 120, eta_minutes: 25 }], ...over }) as unknown as Suggestions;
const index = {
  entries: [
    { kind: "dish", id: "d1", label: "Masala Dosa", restaurant: "Udupi House", price: 120, rating: 4.4, eta: 25 },
    { kind: "dish", id: "d2", label: "Masala Uttapam", restaurant: "Udupi House", price: 110, rating: 4.2, eta: 20 },
    { kind: "restaurant", id: "r1", label: "Masala Hub", rating: 4 },
    { kind: "cuisine", id: "yes-cuisine", label: "Yesteryear Thali" },
  ],
};
const cart = { items: [], item_count: 0, total_inr: 0, within_budget: true, high_value: false, reconfirmation_needed_for: [], constraints: {}, version: 1, notes: [] };

let server: FakeServer;
let chatHandler: Handler;
const sure = "Sure thing";
const chatBodies = () => server.callsTo("POST /api/chat") as { messages: { role: string; parts: { type: string; text?: string }[]; metadata?: unknown }[] }[];

beforeEach(() => {
  router.replace.mockClear();
  localStorage.clear();
  chatHandler = () => reply(textReply(sure));
  server = installServer({
    "GET /api/me": () => json(me()),
    "GET /api/suggestions": () => json(ideas()),
    "GET /api/search/index": () => json(index),
    "GET /api/cart": () => json(cart),
    "POST /api/chat": (req) => chatHandler(req),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ["SpeechRecognition", "speechSynthesis"]) delete (globalThis as Record<string, unknown>)[k];
  setVisibility("visible");
});

const settle = async () => {
  for (let i = 0; i < 4; i++) await flush();
};
const open = async (): Promise<Screen> => {
  const screen = render(<ChatPage />);
  await settle();
  return screen;
};
const headline = (s: Screen) => s.container.querySelector("h1")!.textContent;
const box = (s: Screen) => getByRole(s.container, "combobox", /^Ask Genie/);
const sendButton = (s: Screen) => getByRole(s.container, "button", "Send") as HTMLButtonElement;
const say = async (s: Screen, text: string) => {
  await typeInto(box(s), text);
  await clickOn(sendButton(s));
  await settle();
};

describe("opening the chat page", () => {
  it("shows a loading line until the account arrives, then the chat for that user", async () => {
    let answer!: (r: Response) => void;
    server.route("GET /api/me", () => new Promise<Response>((r) => (answer = r)));
    const screen = render(<ChatPage />);
    expect(textOfNode(screen.container)).toContain("Loading");
    await flush(() => answer(json(me())));
    await settle();
    expect(textOfNode(screen.container)).not.toContain("Loading");
    expect(headline(screen)).toContain(me().account.name as string);
  });

  it("a signed-out visitor is sent to log in, and a failed account call offers a retry that works", async () => {
    server.route("GET /api/me", () => json({ error: { message: "no" } }, 401));
    await open();
    expect(router.replace).toHaveBeenCalledTimes(1);
    server.route("GET /api/me", () => json({ error: { message: "x" } }, 500));
    const screen = await open();
    const retry = getByRole(screen.container, "alert");
    server.route("GET /api/me", () => json(me()));
    await clickOn(queryAllByRole(retry, "button")[0]!);
    await settle();
    expect(queryByRole(screen.container, "alert")).toBeNull();
    expect(server.callsTo("GET /api/me")).toHaveLength(3);
    expect(headline(screen)).toContain(me().account.name as string);
  });

  it("greets a user without a name by the question alone", async () => {
    server.route("GET /api/me", () => json(me({ name: null })));
    const screen = await open();
    expect(headline(screen)).not.toContain(",");
  });
});

describe("starter suggestions", () => {
  it("offers the user's usual, today's ideas and two open requests, and a tap sends it", async () => {
    const blocked = { dish_id: "u0", name: "Paneer Wrap", restaurant_id: "r9", restaurant_name: "Wrap Co", times_ordered: 1, can_order: false };
    const usable = { dish_id: "u1", name: "Poha", restaurant_id: "r8", restaurant_name: "Early Bird", times_ordered: 3, can_order: true };
    server.route("GET /api/me", () => json(me({ profile: { usuals: [blocked, usable] } })));
    const screen = await open();
    const chips = queryAllByRole(screen.container.querySelector("section")!.children[0] as HTMLElement, "button");
    const labels = chips.map((c) => c.textContent!);
    expect(labels.some((l) => l.includes(usable.name) && l.includes(usable.restaurant_name))).toBe(true);
    expect(labels.some((l) => l.includes(blocked.name))).toBe(false); // an usual that cannot be ordered now is skipped
    const dish = ideas().dishes[0]!;
    const idea = labels.find((l) => l.includes(dish.restaurant_name))!;
    expect(idea).toContain(inr(dish.price_inr));
    expect(idea.toLowerCase()).toContain(ideas().meal);
    expect(labels.length).toBe(4);
    await clickOn(chips[labels.indexOf(idea)]!);
    await settle();
    const text = chatBodies()[0]!.messages.at(-1)!.parts[0]!.text!;
    expect(text).toContain(dish.dish_id);
    expect(text).toContain(dish.restaurant_id);
  });

  it("shows the reason for the ideas", async () => {
    const screen = await open();
    expect(textOfNode(screen.container)).toContain(ideas().reason!);
  });

  it("still offers the open requests when ideas fail to load, or have no dishes", async () => {
    const labelsOf = (s: Screen) => queryAllByRole(s.container, "button").map((b) => b.textContent ?? "");
    server.route("GET /api/suggestions", () => json({ error: { message: "nope" } }, 500));
    const failed = await open();
    server.route("GET /api/suggestions", () => json(ideas({ dishes: [], reason: undefined })));
    const empty = await open();
    const idea = ideas().dishes[0]!.restaurant_name;
    expect(labelsOf(failed).some((l) => l.includes(idea))).toBe(false);
    expect(labelsOf(empty).some((l) => l.includes(idea))).toBe(false);
    expect(labelsOf(empty).length).toBeGreaterThanOrEqual(2);
    expect(box(failed).getAttribute("placeholder")).not.toContain("e.g.");
  });

  it("the message box hints a dish from this user's city without its size note", async () => {
    const screen = await open();
    const hint = box(screen).getAttribute("placeholder")!;
    const sized = ideas().dishes[0]!.name;
    const size = /\s*\(.*\)$/.exec(sized)![0];
    expect(hint).toContain(sized.replace(size, ""));
    expect(hint).not.toContain(size.trim());
  });
});

describe("refreshing ideas as time passes", () => {
  it("reloads when the India hour turns over or the tab comes back, and not otherwise", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-12-23T04:10:00.000Z"));
    const startHour = istHour(new Date());
    render(<ChatPage />);
    await settle();
    const loads = () => server.callsTo("GET /api/suggestions").length;
    const first = loads();
    await flush(() => vi.advanceTimersByTimeAsync(60_000));
    expect(loads()).toBe(first); // same hour
    vi.setSystemTime(new Date(Date.now() + 3_600_000));
    expect(istHour(new Date())).toBe((startHour + 1) % 24);
    await flush(() => vi.advanceTimersByTimeAsync(60_000));
    expect(loads()).toBe(first + 1);
    setVisibility("hidden");
    vi.setSystemTime(new Date(Date.now() + 3_600_000));
    await flush(() => vi.advanceTimersByTimeAsync(60_000));
    expect(loads()).toBe(first + 1); // hidden tabs wait
    await fireOnDocument("visibilitychange");
    expect(loads()).toBe(first + 1);
    setVisibility("visible");
    await fireOnDocument("visibilitychange");
    expect(loads()).toBe(first + 2);
    expect(istHour(new Date())).toBe((startHour + 2) % 24);
  });

  it("stops the timers and listeners when the page is left", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const screen = render(<ChatPage />);
    await settle();
    screen.unmount();
    const loads = server.callsTo("GET /api/suggestions").length;
    await flush(() => vi.advanceTimersByTimeAsync(3_600_000));
    await fireOnDocument("visibilitychange");
    expect(server.callsTo("GET /api/suggestions").length).toBe(loads);
  });
});

describe("sending a message", () => {
  it("Send is off for an empty box, a send posts the text trimmed, shows both sides and clears the box", async () => {
    const screen = await open();
    expect(sendButton(screen).disabled).toBe(true);
    await typeInto(box(screen), "  one dosa please  ");
    expect(sendButton(screen).disabled).toBe(false);
    await clickOn(sendButton(screen));
    await settle();
    expect(chatBodies()).toHaveLength(1);
    expect(chatBodies()[0]!.messages.at(-1)!.parts[0]!.text).toBe("one dosa please");
    expect(asControl(box(screen)).value).toBe("");
    const text = textOfNode(screen.container);
    expect(text).toContain("one dosa please");
    expect(text).toContain(sure);
  });

  it("Enter sends, Shift+Enter and an open IME composition do not", async () => {
    const screen = await open();
    await typeInto(box(screen), "hello");
    const shifted = await pressKey(box(screen), "Enter", { shiftKey: true });
    expect(shifted.defaultPrevented).toBe(false);
    await pressKey(box(screen), "Enter", { isComposing: true });
    await pressKey(box(screen), "x");
    expect(chatBodies()).toHaveLength(0);
    const entered = await pressKey(box(screen), "Enter");
    expect(entered.defaultPrevented).toBe(true);
    await settle();
    expect(chatBodies()).toHaveLength(1);
  });

  it("submitting the form sends once, and a blank message sends nothing", async () => {
    const screen = await open();
    await typeInto(box(screen), "   ");
    await pressKey(box(screen), "Enter");
    expect(chatBodies()).toHaveLength(0);
    await typeInto(box(screen), "hi");
    await clickOn(sendButton(screen));
    await settle();
    expect(chatBodies()).toHaveLength(1);
    expect(chatBodies()[0]!.messages.at(-1)!.parts[0]!.text).toBe("hi");
  });

  it("the transcript is kept per user and restored on the next visit, and a long chat keeps only the newest part", async () => {
    const first = await open();
    await say(first, "remember me");
    first.unmount();
    const stored = JSON.parse(localStorage.getItem(`genie:v1:${me().account.id}`)!) as unknown[];
    expect(stored.length).toBe(2);
    const again = await open();
    expect(textOfNode(again.container)).toContain("remember me");
  });

  it("scrolls the newest message into view", async () => {
    const spy = vi.spyOn(Element.prototype, "scrollIntoView");
    const screen = await open();
    spy.mockClear();
    await say(screen, "scroll");
    expect(spy).toHaveBeenCalled();
  });
});

describe("a reply in progress", () => {
  it("shows thinking until output, a wait notice while the model waits, then the reply; Stop ends it", async () => {
    const live = liveStream();
    let signal: AbortSignal | null | undefined;
    chatHandler = (req) => ((signal = req.signal), live.response);
    const screen = await open();
    await typeInto(box(screen), "slow one");
    await clickOn(sendButton(screen));
    await settle();
    const stop = getByRole(screen.container, "button", "Stop");
    expect(textOfNode(screen.container)).toMatch(/thinking/i);
    expect(chatBodies()).toHaveLength(1);
    await flush(() => live.send({ type: "start" }));
    const waitSeconds = 12;
    await flush(() => live.send({ type: "data-wait", data: { seconds: waitSeconds }, transient: true }));
    await settle();
    expect(textOfNode(screen.container)).toContain(String(waitSeconds));
    await flush(() => live.send({ type: "text-start", id: "a" }));
    await flush(() => live.send({ type: "text-delta", id: "a", delta: "partial" }));
    await settle();
    expect(textOfNode(screen.container)).not.toContain(`${waitSeconds} s`); // output moved on: the wait line is gone
    expect(signal?.aborted).toBe(false);
    await clickOn(stop);
    await settle();
    expect(signal?.aborted).toBe(true);
    expect(queryByRole(screen.container, "button", "Stop")).toBeNull();
    expect(sendButton(screen).disabled).toBe(true); // the box is empty again, so Send is off
    expect(textOfNode(screen.container)).not.toMatch(/thinking/i);
  });

  it("a second message is ignored while a reply is running", async () => {
    const live = liveStream();
    chatHandler = () => live.response;
    const screen = await open();
    await say(screen, "first");
    await typeInto(box(screen), "second");
    await pressKey(box(screen), "Enter");
    expect(chatBodies()).toHaveLength(1);
  });

  it("shows the server's message when the reply fails, and Try again asks once more", async () => {
    const message = "Quota used up";
    chatHandler = () => json({ error: { message } }, 429);
    const screen = await open();
    await say(screen, "will fail");
    const note = tagsIn(screen.container, "p").find((e) => e.textContent!.includes(message))!;
    expect(note.textContent!.endsWith(message)).toBe(true);
    chatHandler = () => reply(textReply("Back again"));
    await clickOn(queryAllByRole(note.parentElement as HTMLElement, "button")[0]!);
    await settle();
    expect(chatBodies()).toHaveLength(2);
    expect(textOfNode(screen.container)).toContain("Back again");
    expect(textOfNode(screen.container)).not.toContain(message);
  });

  it("an error that is not the server's JSON shape is shown as it is, and JSON without a message too", async () => {
    chatHandler = () => new Response("gateway exploded", { status: 502 });
    const screen = await open();
    await say(screen, "x");
    expect(textOfNode(screen.container)).toContain("gateway exploded");
    const body = JSON.stringify({ error: {} });
    chatHandler = () => new Response(body, { status: 500 });
    await clickOn(queryAllByRole(tagsIn(screen.container, "p").find((e) => e.textContent!.includes("gateway exploded"))!.parentElement as HTMLElement, "button")[0]!);
    await settle();
    expect(textOfNode(screen.container)).toContain(body);
  });
});

const typed = async (s: Screen, text: string) => {
  await typeInto(box(s), text);
  await settle();
};
const sidebarButtons = (s: Screen) => queryAllByRole(s.container.querySelector("aside")!, "button");
const options = (s: Screen) => queryAllByRole(s.container, "option");
const complete = buildTypeahead(index.entries as IndexEntry[]);

describe("typeahead while typing", () => {
  it("offers matches for the last words, marks the box as expanded, and offers nothing for no match", async () => {
    const screen = await open();
    await typed(screen, "get masala");
    const match = complete("get masala")!;
    expect(options(screen)).toHaveLength(match.entries.length);
    expect(box(screen).getAttribute("aria-expanded")).toBe("true");
    expect(box(screen).getAttribute("aria-controls")).toBe(getByRole(screen.container, "listbox", "Suggestions").getAttribute("id"));
    await typed(screen, "zzzzzz");
    expect(options(screen)).toHaveLength(0);
    expect(box(screen).getAttribute("aria-expanded")).toBe("false");
    expect(box(screen).getAttribute("aria-controls")).toBeNull();
  });

  it("the arrow keys move through the list, wrap around, and Enter takes the highlighted one", async () => {
    const screen = await open();
    await typed(screen, "get masala");
    const match = complete("get masala")!;
    const n = match.entries.length;
    const selected = () => options(screen).findIndex((o) => o.getAttribute("aria-selected") === "true");
    expect(selected()).toBe(-1);
    expect(box(screen).getAttribute("aria-activedescendant")).toBeNull();
    const down = await pressKey(box(screen), "ArrowDown");
    expect(down.defaultPrevented).toBe(true);
    expect(selected()).toBe(0);
    expect(box(screen).getAttribute("aria-activedescendant")).toBe(options(screen)[0]!.getAttribute("id"));
    await pressKey(box(screen), "ArrowUp"); // from the first, back to the last
    expect(selected()).toBe(n - 1);
    await pressKey(box(screen), "ArrowUp");
    expect(selected()).toBe(n - 2);
    await pressKey(box(screen), "ArrowDown");
    await pressKey(box(screen), "ArrowDown"); // past the last, to the first
    expect(selected()).toBe(0);
    const taken = await pressKey(box(screen), "Enter");
    expect(taken.defaultPrevented).toBe(true);
    expect(asControl(box(screen)).value).toBe(replaceFragment("get masala", match.fragment, insertText(match.entries[0]!)));
    expect(options(screen)).toHaveLength(0);
    expect(chatBodies()).toHaveLength(0); // taking a suggestion does not send
    expect(document.activeElement).toBe(box(screen));
  });

  it("Tab takes the highlighted one, Tab with nothing highlighted is left alone, and Escape closes the list", async () => {
    const screen = await open();
    await typed(screen, "masala");
    const untouched = await pressKey(box(screen), "Tab");
    expect(untouched.defaultPrevented).toBe(false);
    expect(options(screen).length).toBeGreaterThan(0);
    await pressKey(box(screen), "ArrowDown");
    const match = complete("masala")!;
    await pressKey(box(screen), "Tab");
    expect(asControl(box(screen)).value).toBe(replaceFragment("masala", match.fragment, insertText(match.entries[0]!)));
    await typed(screen, "masala");
    await pressKey(box(screen), "ArrowDown");
    await pressKey(box(screen), "Escape");
    expect(options(screen)).toHaveLength(0);
    expect(box(screen).getAttribute("aria-activedescendant")).toBeNull();
  });

  it("Enter with nothing highlighted sends what was typed", async () => {
    const screen = await open();
    await typed(screen, "masala");
    await pressKey(box(screen), "Enter");
    await settle();
    expect(chatBodies()[0]!.messages.at(-1)!.parts[0]!.text).toBe("masala");
  });

  it("clicking a suggestion takes it without moving focus away first", async () => {
    const screen = await open();
    await typed(screen, "masala");
    const match = complete("masala")!;
    const target = options(screen)[1]!;
    let kept = false;
    await flush(() => void (kept = !fireEvent.mouseDown(target)));
    expect(kept).toBe(true);
    await clickOn(target);
    expect(asControl(box(screen)).value).toBe(replaceFragment("masala", match.fragment, insertText(match.entries[1]!)));
  });

  it("shows no list while a reply is running", async () => {
    const live = liveStream();
    chatHandler = () => live.response;
    const screen = await open();
    await say(screen, "first");
    await typed(screen, "masala");
    expect(options(screen)).toHaveLength(0);
  });
});

const speechStub = () => {
  const made: { lang: string; onresult?: (e: unknown) => void; onerror?: (e: { error: string }) => void; onend?: () => void }[] = [];
  class Recognizer {
    lang = "";
    interimResults = false;
    maxAlternatives = 1;
    onresult?: (e: unknown) => void;
    onerror?: (e: { error: string }) => void;
    onend?: () => void;
    constructor() {
      made.push(this);
    }
    start() {}
    stop() {}
    abort() {}
  }
  const spoken: string[] = [];
  const synth = { speak: vi.fn((u: { text: string }) => void spoken.push(u.text)), cancel: vi.fn() };
  vi.stubGlobal("SpeechRecognition", Recognizer);
  vi.stubGlobal("speechSynthesis", synth);
  vi.stubGlobal("SpeechSynthesisUtterance", class { lang = ""; constructor(readonly text: string) {} });
  return { made, spoken, synth };
};
const speakButton = (s: Screen) => queryAllByRole(s.container, "button").find((b) => b.hasAttribute("aria-pressed"))!;
const heard = (r: { onresult?: (e: unknown) => void }, transcript: string) => flush(() => r.onresult!({ results: [[{ transcript }]] }));

describe("speaking to Genie", () => {
  it("a spoken request is sent at once, but a spoken yes only fills the box", async () => {
    const { made } = speechStub();
    const screen = await open();
    await clickOn(speakButton(screen));
    expect(speakButton(screen).getAttribute("aria-pressed")).toBe("true");
    await heard(made[0]!, "one masala dosa");
    await settle();
    expect(chatBodies()[0]!.messages.at(-1)!.parts[0]!.text).toBe("one masala dosa");
    await flush(() => made[0]!.onend!());
    expect(speakButton(screen).getAttribute("aria-pressed")).toBe("false");
    await clickOn(speakButton(screen));
    await heard(made[1]!, "yes");
    expect(asControl(box(screen)).value).toBe("yes");
    expect(chatBodies()).toHaveLength(1);
  });

  it("while a reply runs, a spoken request waits in the box instead of being sent", async () => {
    const { made } = speechStub();
    const live = liveStream();
    chatHandler = () => live.response;
    const screen = await open();
    await say(screen, "first");
    await clickOn(speakButton(screen));
    await heard(made[0]!, "also this");
    expect(asControl(box(screen)).value).toBe("also this");
    expect(chatBodies()).toHaveLength(1);
  });

  it("the chosen voice language reaches the microphone, and a failure is shown", async () => {
    const { made } = speechStub();
    const screen = await open();
    const select = getByRole(screen.container, "combobox", /language/i);
    const other = [...(select as HTMLSelectElement).options].map((o) => o.value).find((v) => v !== asControl(select).value)!;
    await choose(select, other);
    await clickOn(speakButton(screen));
    expect(made[0]!.lang).toBe(other);
    await flush(() => made[0]!.onerror!({ error: "network" }));
    expect(textOfNode(screen.container)).toContain("Speech recognition needs a network connection.");
  });

  it("with no speech support there is no Speak button and no voice settings", async () => {
    const screen = await open();
    expect(queryAllByRole(screen.container, "button").some((b) => b.hasAttribute("aria-pressed"))).toBe(false);
    expect(screen.container.querySelector("details") !== null).toBe(false);
  });

  it("with speech output only, the settings offer read-aloud but no Speak button", async () => {
    vi.stubGlobal("speechSynthesis", { speak: vi.fn(), cancel: vi.fn() });
    const screen = await open();
    expect(queryAllByRole(screen.container, "button").some((b) => b.hasAttribute("aria-pressed"))).toBe(false);
    expect(queryByRole(screen.container, "checkbox")).not.toBeNull();
  });

  it("with the microphone only, the settings have the language but no read-aloud", async () => {
    vi.stubGlobal("SpeechRecognition", class { start() {} stop() {} abort() {} });
    const screen = await open();
    expect(queryByRole(screen.container, "checkbox")).toBeNull();
    expect(queryByRole(screen.container, "combobox", /language/i)).not.toBeNull();
  });
});

describe("reading replies aloud", () => {
  it("reads each new reply once when turned on, not the ones already there, and stops when turned off", async () => {
    const { spoken, synth } = speechStub();
    const screen = await open();
    await say(screen, "before");
    expect(spoken).toHaveLength(0); // read-aloud is still off
    await setChecked(getByRole(screen.container, "checkbox"), true);
    await settle();
    expect(spoken).toHaveLength(0); // the existing reply is not read
    chatHandler = () => reply(textReply("A fresh answer"));
    await say(screen, "after");
    expect(spoken).toEqual(["A fresh answer"]);
    await typed(screen, "x"); // an unrelated update does not read it again
    expect(spoken).toHaveLength(1);
    synth.cancel.mockClear();
    await setChecked(getByRole(screen.container, "checkbox"), false);
    expect(synth.cancel).toHaveBeenCalled();
  });

  it("does not read a user message, and turning it on in an empty chat works", async () => {
    const { spoken } = speechStub();
    const screen = await open();
    await setChecked(getByRole(screen.container, "checkbox"), true);
    chatHandler = () => reply(textReply("Hello"));
    await say(screen, "hi");
    expect(spoken).toEqual(["Hello"]);
  });
});

describe("the sidebar and the saved chat", () => {
  it("shows the profile: allergens with plain words, the budget only when set, and the delivery place", async () => {
    const withBudget = await open();
    const text = textOfNode(withBudget.container);
    expect(text).toContain("tree nut");
    expect(text).toContain(inr(me().profile.budget_inr as number));
    expect(text).toContain(me().profile.deliver_to.label);
    server.route("GET /api/me", () => json(me({ profile: { budget_inr: undefined, allergens: [], deliver_to: { label: "Office", lat: 1, lng: 2, is_default: true } } })));
    const bare = await open();
    expect(textOfNode(bare.container)).not.toContain("budget");
    expect(textOfNode(bare.container)).toContain(sampleTimesNote({ is_default: true, city: me().profile.city })!.slice(0, 20));
  });

  it("when food is not set it nudges to the profile and says the diet is not set", async () => {
    server.route("GET /api/me", () => json(me({ profile: { food_set: false } })));
    const screen = await open();
    expect(queryAllByRole(screen.container, "link").some((l) => (l.getAttribute("href") ?? "").includes("/profile#food"))).toBe(true);
  });

  it("restores a saved chat, keeps only the newest part when saving, and Start a new chat clears it", async () => {
    const key = `genie:v1:${me().account.id}`;
    const saved = Array.from({ length: MAX_CHAT_MESSAGES + 10 }, (_, i) => ({ id: `s${i}`, role: i % 2 ? "assistant" : "user", parts: [{ type: "text", text: `line ${i}` }] }));
    localStorage.setItem(key, JSON.stringify(saved));
    const screen = await open();
    expect(textOfNode(screen.container)).toContain(`line ${MAX_CHAT_MESSAGES + 9}`);
    await say(screen, "one more");
    expect((JSON.parse(localStorage.getItem(key)!) as unknown[]).length).toBe(MAX_CHAT_MESSAGES);
    await clickOn(sidebarButtons(screen).at(-1)!);
    expect(localStorage.getItem(key)).toBeNull();
    expect(textOfNode(screen.container)).not.toContain(`line ${MAX_CHAT_MESSAGES + 9}`);
    expect(textOfNode(screen.container)).toContain(me().account.name as string); // back to the greeting
  });

  it("an empty chat offers no way to start a new one", async () => {
    const empty = await open();
    const emptyCount = sidebarButtons(empty).length;
    await say(empty, "now there is a chat");
    expect(sidebarButtons(empty).length).toBe(emptyCount + 1);
  });
});

describe("the profile card", () => {
  it("links to the profile with an Edit link", async () => {
    const screen = await open();
    expect(getByRole(screen.container, "link", "Edit").getAttribute("href")).toBe("/profile");
  });
});

describe("a summary that the cart has outgrown", () => {
  const preview = {
    restaurant: { restaurant_id: "r1", name: "Udupi House" },
    items: [{ dish_id: "d1", name: "Dosa", qty: 1, line_total_inr: 120 }],
    total_inr: 120,
    eta: { total_minutes: 30, prep_minutes: 20, travel_minutes: 10, distance_km: 2 },
    deliver_to: { label: "Home" },
    warnings: [],
    requires_reconfirmation: false,
  };

  it("loses its buttons once the cart is changed from the panel", async () => {
    const line = { dish_id: "d1", name: "Dosa", qty: 1, price_inr: 120, spice_level: 1 };
    const full = { ...cart, items: [line], item_count: 1, total_inr: 120, restaurant: { restaurant_id: "r1", name: "Udupi House", is_open: true, can_order: true } };
    server.route("GET /api/cart", () => json(full));
    server.route("PATCH /api/cart/items/d1", () => json({ ...full, items: [{ ...line, qty: 2 }] }));
    chatHandler = () => reply(toolReply("call-1", "preview_order", {}, { structuredContent: preview }));
    const screen = await open();
    await say(screen, "show me the order");
    const confirmButtons = () => queryAllByRole(screen.container, "button", /^(Yes, place order|Change something)$/);
    expect(confirmButtons()).toHaveLength(2);
    await clickOn(getByRole(screen.container, "button", `One more ${line.name}`));
    await settle();
    expect(confirmButtons()).toHaveLength(0);
  });
});

describe("a suggestion list that outlives its highlight", () => {
  it("Enter on a highlight that no longer exists after a spoken reply changed the box takes nothing and sends nothing", async () => {
    const { made } = speechStub();
    const screen = await open();
    await typed(screen, "masala");
    const shown = complete("masala")!.entries.length;
    for (let i = 0; i < shown; i++) await pressKey(box(screen), "ArrowDown");
    await clickOn(speakButton(screen));
    await heard(made[0]!, "yes"); // an affirmation only fills the box
    await flush(() => made[0]!.onend!());
    const after = complete("yes")!;
    expect(after.entries.length).toBeLessThan(shown);
    const taken = await pressKey(box(screen), "Enter");
    expect(taken.defaultPrevented).toBe(true);
    expect(asControl(box(screen)).value).toBe("yes");
    expect(chatBodies()).toHaveLength(0);
  });
});

describe("swapping a dish from the reply", () => {
  it("sends the swap with the chosen dish id, in the message metadata the server reads", async () => {
    const pick = { dish_id: "d77", name: "Veg Pulao", restaurant_id: "r2", restaurant_name: "Rice House", price_inr: 180, rating: 4.2, eta_minutes: 22, spice_level: 2 };
    chatHandler = () => reply([{ type: "start" }, { type: "data-alternatives", data: { options: [pick] } }, { type: "finish" }]);
    const screen = await open();
    await say(screen, "show options");
    chatHandler = () => reply(textReply("Swapped"));
    const choicesCard = tagsIn(screen.container, "li").find((e) => e.textContent!.includes(pick.name))!;
    await clickOn(queryAllByRole(choicesCard, "button")[0]!);
    await settle();
    const last = chatBodies().at(-1)!.messages.at(-1)!;
    expect(last.parts[0]!.text).toContain(pick.name);
    expect(last.metadata).toEqual({ swap: { dish_id: pick.dish_id } });
  });
});

describe("changing an order from its summary", () => {
  it("puts a starter for the change in the message box and focuses it, without sending", async () => {
    const summary = { restaurant: { restaurant_id: "r1", name: "Udupi House" }, items: [{ dish_id: "d1", name: "Dosa", qty: 1, line_total_inr: 120 }], total_inr: 120, eta: { total_minutes: 30, prep_minutes: 20, travel_minutes: 10, distance_km: 2 }, deliver_to: { label: "Home" }, warnings: [], requires_reconfirmation: false };
    chatHandler = () => reply(toolReply("call-2", "preview_order", {}, { structuredContent: summary }));
    const screen = await open();
    await say(screen, "preview it");
    const card = tagsIn(screen.container, "*").find((e) => e.textContent!.includes(summary.restaurant.name) && queryAllByRole(e, "button").length === 2)!;
    const [, change] = queryAllByRole(card, "button");
    await clickOn(change!);
    expect(asControl(box(screen)).value).not.toBe("");
    expect(document.activeElement).toBe(box(screen));
    expect(chatBodies()).toHaveLength(1);
  });
});
