/**
 * A small in-memory browser for UI tests: just enough DOM for react-dom/client, plus helpers that
 * find elements the way a user does (role and accessible name) and act on them (click, type, keys).
 * There is no jsdom in this project, so this stands in for it. No network, timers or I/O of its own.
 */
import { act } from "react";
import { afterEach } from "vitest";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

type Listener = (event: FakeEvent) => void;
interface ListenerEntry {
  fn: Listener;
  capture: boolean;
}

export class FakeEvent {
  target: FakeNode | null = null;
  currentTarget: FakeNode | null = null;
  defaultPrevented = false;
  propagationStopped = false;
  isTrusted = true;
  timeStamp = 0;
  eventPhase = 0;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  [extra: string]: unknown;
  constructor(
    readonly type: string,
    init: { bubbles?: boolean; cancelable?: boolean; [k: string]: unknown } = {},
  ) {
    const { bubbles = true, cancelable = true, ...rest } = init;
    this.bubbles = bubbles;
    this.cancelable = cancelable;
    Object.assign(this, rest);
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.propagationStopped = true;
  }
  stopImmediatePropagation() {
    this.propagationStopped = true;
  }
  get nativeEvent() {
    return this;
  }
}

class Target {
  private listeners = new Map<string, ListenerEntry[]>();
  addEventListener(type: string, fn: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((l) => !(l.fn === fn && l.capture === capture)),
    );
  }
  protected fire(event: FakeEvent, capture: boolean) {
    for (const l of [...(this.listeners.get(event.type) ?? [])]) {
      if (l.capture === capture || (event.target as unknown) === this) {
        event.currentTarget = this as unknown as FakeNode;
        l.fn(event);
      }
    }
  }
  protected parentForEvent(): Target | null {
    return null;
  }
  dispatchEvent(event: FakeEvent): boolean {
    event.target = this as unknown as FakeNode;
    const path: Target[] = [this];
    for (let n = this.parentForEvent(); n; n = n.parentForEvent()) path.push(n);
    for (let i = path.length - 1; i > 0 && !event.propagationStopped; i--) path[i]!.fire(event, true);
    if (!event.propagationStopped) this.fire(event, false);
    if (event.bubbles) for (let i = 1; i < path.length && !event.propagationStopped; i++) path[i]!.fire(event, false);
    return !event.defaultPrevented;
  }
}

export class FakeNode extends Target {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument!: FakeDocument;
  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
  ) {
    super();
  }
  protected override parentForEvent() {
    return this.parentNode;
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null;
  }
  get nextSibling(): FakeNode | null {
    const sibs = this.parentNode?.childNodes;
    return sibs ? (sibs[sibs.indexOf(this) + 1] ?? null) : null;
  }
  get previousSibling(): FakeNode | null {
    const sibs = this.parentNode?.childNodes;
    return sibs ? (sibs[sibs.indexOf(this) - 1] ?? null) : null;
  }
  appendChild<T extends FakeNode>(child: T): T {
    return this.insertBefore(child, null);
  }
  insertBefore<T extends FakeNode>(child: T, before: FakeNode | null): T {
    child.parentNode?.removeChild(child);
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild<T extends FakeNode>(child: T): T {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  getRootNode(): FakeNode {
    return this.parentNode ? this.parentNode.getRootNode() : this;
  }
  contains(other: FakeNode | null): boolean {
    for (let n = other; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value) this.appendChild(this.ownerDocument.createTextNode(value));
  }
}

class FakeText extends FakeNode {
  constructor(public data: string) {
    super(3, "#text");
  }
  get nodeValue() {
    return this.data;
  }
  set nodeValue(v: string) {
    this.data = v;
  }
  override get textContent() {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = v;
  }
}

class FakeStyle {
  setProperty(name: string, value: string) {
    (this as Record<string, unknown>)[name] = value;
  }
  removeProperty(name: string) {
    delete (this as Record<string, unknown>)[name];
  }
}

export class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map<string, string>();
  style = new FakeStyle();
  scrollIntoView(options?: unknown) {
    void options;
  }
  constructor(tag: string) {
    super(1, tag.toUpperCase());
    this.tagName = tag.toUpperCase();
  }
  get localName() {
    return this.tagName.toLowerCase();
  }
  setAttribute(name: string, value: unknown) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  getAttributeNames() {
    return [...this.attributes.keys()];
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  setAttributeNS(_ns: string | null, name: string, value: unknown) {
    this.setAttribute(name, value);
  }
  removeAttributeNS(_ns: string | null, name: string) {
    this.removeAttribute(name);
  }
  /** The properties React sets directly instead of through attributes. */
  disabled = false;
  tabIndex = 0;
  get children() {
    return this.childNodes.filter((n): n is FakeElement => n.nodeType === 1);
  }
  get isDisabled() {
    return this.disabled || this.attributes.has("disabled");
  }
  focus() {
    const doc = this.ownerDocument;
    if (doc.activeElement === this) return;
    const prev = doc.activeElement;
    doc.activeElement = this;
    prev?.dispatchEvent(new FakeEvent("blur", { bubbles: false }));
    this.dispatchEvent(new FakeEvent("focus", { bubbles: false }));
    this.dispatchEvent(new FakeEvent("focusin"));
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }
  /** A click, and like a browser, a click on a submit button submits its form unless the click was cancelled. */
  click() {
    if (this.isDisabled) return;
    const proceed = this.dispatchEvent(new FakeEvent("click"));
    const type = this.getAttribute("type") ?? "submit";
    if (!proceed || this.localName !== "button" || type !== "submit") return;
    for (let p = this.parentNode; p; p = p.parentNode) {
      if (p instanceof FakeElement && p.localName === "form") {
        p.dispatchEvent(new FakeEvent("submit"));
        return;
      }
    }
  }
}

class FakeOption extends FakeElement {
  selected = false;
  defaultSelected = false;
  get value() {
    return this.attributes.get("value") ?? this.textContent;
  }
  set value(v: string) {
    this.setAttribute("value", v);
  }
}

class FakeTextControl extends FakeElement {
  private _value: string | undefined;
  defaultValue = "";
  checked = false;
  defaultChecked = false;
  type = "text";
  selectionStart = 0;
  selectionEnd = 0;
  get value(): string {
    return this._value ?? this.defaultValue;
  }
  set value(v: string) {
    this._value = String(v);
  }
}

class FakeSelect extends FakeElement {
  multiple = false;
  get options(): FakeOption[] {
    const out: FakeOption[] = [];
    const walk = (n: FakeNode) =>
      n.childNodes.forEach((c) => {
        if (c instanceof FakeOption) out.push(c);
        else walk(c);
      });
    walk(this);
    return out;
  }
  get value(): string {
    return this.options.find((o) => o.selected)?.value ?? "";
  }
  set value(v: string) {
    for (const o of this.options) o.selected = o.value === v;
  }
}

const CLASSES: Record<string, new (tag: string) => FakeElement> = { textarea: FakeTextControl, input: FakeTextControl, select: FakeSelect, option: FakeOption };

export class FakeDocument extends FakeNode {
  activeElement: FakeElement | null = null;
  visibilityState: "visible" | "hidden" = "visible";
  body: FakeElement;
  documentElement: FakeElement;
  defaultView = globalThis;
  /** React asks whether the browser supports `input` events by looking for this property. */
  oninput = null;
  constructor() {
    super(9, "#document");
    this.ownerDocument = this;
    this.documentElement = this.createElement("html");
    this.body = this.createElement("body");
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }
  createElement(tag: string) {
    const el = new (CLASSES[tag.toLowerCase()] ?? FakeElement)(tag);
    el.ownerDocument = this;
    return el;
  }
  createElementNS(_ns: string, tag: string) {
    return this.createElement(tag);
  }
  createTextNode(data: string) {
    const t = new FakeText(data);
    t.ownerDocument = this;
    return t;
  }
}

/** Installs the fake browser on globalThis. Runs when this module loads. */
export function installBrowser(): FakeDocument {
  const doc = new FakeDocument();
  const g = globalThis as Record<string, unknown>;
  const store = new Map<string, string>();
  const set = (k: string, value: unknown) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  set("window", globalThis);
  set("document", doc);
  set("navigator", { clipboard: { writeText: async () => undefined }, userAgent: "test" });
  set("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  });
  set("location", { pathname: "/chat", search: "", hash: "" });
  set("HTMLElement", FakeElement);
  set("HTMLIFrameElement", class {});
  set("Node", FakeNode);
  set("IS_REACT_ACT_ENVIRONMENT", true);
  // Window-level listeners are kept but never reached by element events.
  if (!("addEventListener" in globalThis)) {
    const t = new Target();
    g.addEventListener = t.addEventListener.bind(t);
    g.removeEventListener = t.removeEventListener.bind(t);
  }
  return doc;
}

// react-dom decides at load time whether a browser exists, so the fake one goes in first.
installBrowser();
const { createRoot } = await import("react-dom/client");

export interface Screen {
  container: FakeElement;
  root: Root;
  unmount: () => Promise<void>;
}

const mounted = new Set<Screen>();
// Every screen a test mounted is removed after it, so effects and timers of one test never reach the next.
afterEach(async () => {
  for (const screen of [...mounted]) await screen.unmount();
});

/** Mounts the element into a fresh container and flushes its effects. */
export async function render(ui: ReactNode): Promise<Screen> {
  const doc = document as unknown as FakeDocument;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(ui));
  const screen: Screen = {
    container,
    root,
    unmount: async () => {
      if (!mounted.delete(screen)) return;
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
  mounted.add(screen);
  return screen;
}

/** Runs work that updates React state, and lets resolved promises and effects settle. */
export const flush = (work?: () => unknown) => act(async () => void (await work?.()));

export const descendants = (root: FakeNode): FakeElement[] => root.childNodes.flatMap((c) => (c instanceof FakeElement ? [c, ...descendants(c)] : []));

const IMPLICIT_ROLE = (el: FakeElement): string | undefined => {
  const explicit = el.getAttribute("role");
  if (explicit) return explicit;
  switch (el.localName) {
    case "button":
      return "button";
    case "a":
      return el.hasAttribute("href") ? "link" : undefined;
    case "h1":
    case "h2":
    case "h3":
      return "heading";
    case "ul":
    case "ol":
      return "list";
    case "li":
      return "listitem";
    case "select":
      return "combobox";
    case "textarea":
      return "textbox";
    case "input":
      return (el as FakeTextControl).type === "checkbox" || el.getAttribute("type") === "checkbox" ? "checkbox" : "textbox";
    case "details":
      return "group";
    default:
      return undefined;
  }
};

/** Accessible name: aria-label, else the label that points at or wraps the control, else its own text. */
export function nameOf(el: FakeElement): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria;
  const id = el.getAttribute("id");
  const root = el.getRootNode();
  if (id) {
    const label = descendants(root).find((n) => n.localName === "label" && n.getAttribute("for") === id);
    if (label) return label.textContent.trim();
  }
  for (let p = el.parentNode; p; p = p.parentNode) if (p instanceof FakeElement && p.localName === "label") return p.textContent.trim();
  return el.textContent.trim();
}

const matches = (name: string | RegExp | undefined, actual: string) => (name === undefined ? true : typeof name === "string" ? actual === name : name.test(actual));

export function queryAllByRole(scope: FakeNode, role: string, name?: string | RegExp): FakeElement[] {
  return descendants(scope).filter((el) => IMPLICIT_ROLE(el) === role && matches(name, nameOf(el)));
}

export function getByRole(scope: FakeNode, role: string, name?: string | RegExp): FakeElement {
  const found = queryAllByRole(scope, role, name);
  if (found.length !== 1) throw new Error(`Expected one ${role} named ${String(name)}, found ${found.length}`);
  return found[0]!;
}

export const queryByRole = (scope: FakeNode, role: string, name?: string | RegExp): FakeElement | null => queryAllByRole(scope, role, name)[0] ?? null;

/** Elements whose own text (not their descendants') matches. */
export function queryAllByText(scope: FakeNode, text: string | RegExp): FakeElement[] {
  return descendants(scope).filter((el) => {
    const own = el.childNodes.filter((c) => c instanceof FakeText).map((c) => c.textContent).join("");
    return own.trim() !== "" && matches(text, own.trim());
  });
}

export const textOfNode = (el: FakeNode) => el.textContent.replace(/\s+/g, " ").trim();

export function clickOn(el: FakeElement) {
  return flush(() => el.click());
}

/** Types into a controlled field the way a browser does: set the value underneath React, then fire input. */
export function typeInto(el: FakeElement, value: string) {
  return flush(() => {
    const proto = Object.getPrototypeOf(el) as object;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new FakeEvent("input"));
  });
}

export async function pressKey(el: FakeElement, key: string, init: Record<string, unknown> = {}) {
  const event = new FakeEvent("keydown", { key, isComposing: false, shiftKey: false, ...init });
  await flush(() => el.dispatchEvent(event));
  return event;
}

export function setChecked(el: FakeElement, checked: boolean) {
  return flush(() => {
    (el as FakeTextControl).checked = checked;
    el.dispatchEvent(new FakeEvent("click"));
  });
}

export function choose(select: FakeElement, value: string) {
  return flush(() => {
    (select as FakeSelect).value = value;
    select.dispatchEvent(new FakeEvent("change"));
  });
}

export const asControl = (el: FakeElement) => el as FakeTextControl;

/** Pretends the tab is shown or hidden. */
export const setVisibility = (state: "visible" | "hidden") => void ((document as unknown as FakeDocument).visibilityState = state);

/** Fires an event on the document, as the browser does for a tab change. */
export const fireOnDocument = (type: string) => flush(() => (document as unknown as FakeDocument).dispatchEvent(new FakeEvent(type)));
