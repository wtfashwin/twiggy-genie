/**
 * A small stand-in for a browser, so page components run with real state, effects, refs and events
 * without a DOM library. React's hooks are replaced (see `withHooks`) by a runtime that keeps their
 * state per position in the tree. `mount` renders to a tree of plain host nodes the test can query
 * and poke: call a node's own `onClick`/`onChange`/`onSubmit` with `app.fire`.
 *
 * This file must not import "react": it is loaded from inside the mock of it.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface Host {
  type: string;
  props: Record<string, any>;
  children: Child[];
  /** Where the node sits in the tree: the same place keeps the same path across renders. */
  path: string;
  focus(): void;
}
export type Child = Host | string;

interface Slot {
  value?: any;
  deps?: readonly unknown[];
  cleanup?: unknown;
  effect?: () => unknown;
}
interface Instance {
  slots: Slot[];
  at: number;
  seen: boolean;
}

const ELEMENT = (x: unknown): x is { type: unknown; props: Record<string, any>; key: unknown } => typeof x === "object" && x !== null && "type" in x && "props" in x;
const sameDeps = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

let session: Session | undefined;
function enter(next: Session | undefined) {
  const prev = session;
  session = next;
  return prev;
}
let instance: Instance | undefined;

class Session {
  instances = new Map<string, Instance>();
  dirty = false;
  renders = 0;
  rendering = false;
  scheduled = false;
  focused: Host | undefined;
  tree: Child[] = [];
  pendingRefs: Array<() => void> = [];
  pendingEffects: Array<{ slot: Slot }> = [];
  ids = 0;
  constructor(public root: unknown) {}

  schedule() {
    this.dirty = true;
    if (this.rendering || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.flush();
    });
  }

  flush() {
    for (let i = 0; this.dirty && i < 50; i++) this.render();
  }

  render() {
    this.dirty = false;
    this.renders++;
    this.rendering = true;
    const prev = enter(this);
    try {
      for (const inst of this.instances.values()) inst.seen = false;
      this.tree = this.visit(this.root, "r");
      for (const [path, inst] of [...this.instances]) {
        if (inst.seen) continue;
        for (const s of inst.slots) if (typeof s.cleanup === "function") (s.cleanup as () => void)();
        this.instances.delete(path);
      }
      for (const attach of this.pendingRefs.splice(0)) attach();
      for (const { slot } of this.pendingEffects.splice(0)) {
        if (typeof slot.cleanup === "function") (slot.cleanup as () => void)();
        slot.cleanup = slot.effect?.();
      }
    } finally {
      this.rendering = false;
      enter(prev);
    }
  }

  visit(node: unknown, path: string): Child[] {
    if (node === null || node === undefined || typeof node === "boolean") return [];
    if (typeof node === "string" || typeof node === "number") return [String(node)];
    if (Array.isArray(node)) return node.flatMap((n, i) => this.visit(n, `${path}/${ELEMENT(n) && n.key != null ? `k${String(n.key)}` : i}`));
    if (!ELEMENT(node)) return [];
    const { type, props } = node;
    if (typeof type === "string") {
      const here = `${path}/${type}`;
      const host: Host = { type, props, path: here, children: this.visit(props.children, here), focus: () => void (this.focused = host) };
      if (props.ref) {
        const ref = props.ref;
        this.pendingRefs.push(() => (typeof ref === "function" ? ref(host) : void (ref.current = host)));
      }
      return [host];
    }
    if (typeof type === "function") {
      const name = `${path}:${(type as { name?: string }).name ?? "anon"}`;
      let inst = this.instances.get(name);
      if (!inst) this.instances.set(name, (inst = { slots: [], at: 0, seen: true }));
      inst.seen = true;
      inst.at = 0;
      const outer = instance;
      instance = inst;
      let out: unknown;
      try {
        out = (type as (p: unknown) => unknown)(props);
      } finally {
        instance = outer;
      }
      return this.visit(out, name);
    }
    // Fragments and Suspense just pass their children through.
    return this.visit(props.children, path);
  }
}

function slot(): Slot {
  if (!instance) throw new Error("hook called outside a rendered component");
  const i = instance.at++;
  return (instance.slots[i] ??= {});
}

/** The hook set to give vi.mock("react"). */
export function withHooks<T extends object>(real: T): T {
  const useState = (init: unknown) => {
    const sl = slot();
    const owner = session!;
    if (!("value" in sl)) sl.value = typeof init === "function" ? (init as () => unknown)() : init;
    const set = (next: unknown) => {
      const value = typeof next === "function" ? (next as (p: unknown) => unknown)(sl.value) : next;
      if (Object.is(value, sl.value)) return;
      sl.value = value;
      owner.schedule();
    };
    return [sl.value, set];
  };
  const useEffect = (effect: () => unknown, deps?: readonly unknown[]) => {
    const sl = slot();
    if (sl.deps && sameDeps(sl.deps, deps)) return;
    sl.deps = deps;
    sl.effect = effect;
    session!.pendingEffects.push({ slot: sl });
  };
  const useRef = (init: unknown) => {
    const sl = slot();
    if (!("value" in sl)) sl.value = { current: init };
    return sl.value;
  };
  const remember = (make: () => unknown, deps: readonly unknown[]) => {
    const sl = slot();
    if (!sl.deps || !sameDeps(sl.deps, deps)) {
      sl.deps = deps;
      sl.value = make();
    }
    return sl.value;
  };
  const useMemo = remember;
  const useCallback = (fn: unknown, deps: readonly unknown[]) => remember(() => fn, deps);
  const useId = () => {
    const sl = slot();
    sl.value ??= `:r${session!.ids++}:`;
    return sl.value;
  };
  return { ...real, useState, useEffect, useLayoutEffect: useEffect, useRef, useMemo, useCallback, useId };
}

/** A stand-in for next/link: a plain anchor. */
export const linkMock = { default: (props: Record<string, any>) => ({ type: "a", props, key: null }) };

const textOf = (c: Child): string => (typeof c === "string" ? c : c.children.map(textOf).join(""));

export type Match = (n: Host) => boolean;

export interface App {
  /** The rendered tree. */
  readonly tree: Child[];
  /** The element that last took focus. */
  readonly focused: Host | undefined;
  /** How many times the tree has been rendered. A late answer that changes state shows up as an extra render. */
  readonly renders: number;
  /** True when this node, as it is now, is the one that last took focus. */
  isFocused(node: Host): boolean;
  text(node?: Host): string;
  /** The nodes under `node` that match. */
  within(node: Host, match: Match): Host[];
  all(match: Match): Host[];
  /** The one node that matches; fails when there are none or several. */
  get(match: Match): Host;
  query(match: Match): Host | undefined;
  /** Call a handler prop on a node, then let promises and re-renders settle. */
  fire(node: Host, handler: string, ...args: unknown[]): Promise<void>;
  /** Re-render pending changes and let promise chains finish. */
  settle(): Promise<void>;
  rerender(element: unknown): Promise<void>;
  unmount(): void;
}

export const by = {
  type: (type: string, props: Record<string, unknown> = {}): Match => (n) => n.type === type && Object.entries(props).every(([k, v]) => n.props[k] === v),
  role: (role: string, name?: string | RegExp): Match => (n) => (n.props.role ?? implicitRole(n)) === role && (name === undefined || matches(accessibleName(n), name)),
  text: (text: string | RegExp): Match => (n) => matches(textOf(n), text) && !n.children.some((c) => typeof c !== "string" && matches(textOf(c), text)),
};
const matches = (value: string, want: string | RegExp) => (typeof want === "string" ? value === want : want.test(value));
const implicitRole = (n: Host) => (n.type === "button" ? "button" : n.type === "a" ? "link" : n.type === "form" ? "form" : n.type === "input" ? "textbox" : undefined);
/** aria-label first, then the node's own text: enough to find controls by what the user would read. */
export const accessibleName = (n: Host): string => n.props["aria-label"] ?? textOf(n);

/** The input a label points at: the label's own input, or the one its htmlFor names. */
export function field(app: App, label: string | RegExp): Host {
  const wrapper = app.query((n) => n.type === "label" && matches(textOf(n), label) && !!findIn(n, (c) => c.type === "input" || c.type === "select"));
  if (wrapper) return findIn(wrapper, (c) => c.type === "input" || c.type === "select")!;
  const forLabel = app.get((n) => n.type === "label" && matches(textOf(n), label));
  return app.get((n) => n.type === "input" && n.props.id === forLabel.props.htmlFor);
}
function findIn(node: Host, match: Match): Host | undefined {
  for (const c of node.children) {
    if (typeof c === "string") continue;
    if (match(c)) return c;
    const deeper = findIn(c, match);
    if (deeper) return deeper;
  }
  return undefined;
}

export function mount(element: unknown): App {
  const sess = new Session(element);
  sess.render();
  sess.flush();
  const walk = (children: Child[], out: Host[]) => {
    for (const c of children) {
      if (typeof c === "string") continue;
      out.push(c);
      walk(c.children, out);
    }
    return out;
  };
  const app: App = {
    get tree() {
      return sess.tree;
    },
    get focused() {
      return sess.focused;
    },
    get renders() {
      return sess.renders;
    },
    isFocused: (node) => sess.focused?.path === node.path,
    within: (node, match) => walk(node.children, []).filter(match),
    text: (node) => (node ? textOf(node) : sess.tree.map(textOf).join("")),
    all: (match) => walk(sess.tree, []).filter(match),
    query: (match) => app.all(match)[0],
    get: (match) => {
      const found = app.all(match);
      if (found.length !== 1) throw new Error(`expected one match, found ${found.length}`);
      return found[0]!;
    },
    async fire(node, handler, ...args) {
      const fn = node.props[handler] as ((...a: unknown[]) => unknown) | undefined;
      if (typeof fn !== "function") throw new Error(`${node.type} has no ${handler}`);
      await fn(...args);
      await app.settle();
    },
    async settle() {
      for (let i = 0; i < 40; i++) {
        await Promise.resolve();
        sess.flush();
      }
    },
    async rerender(next) {
      sess.root = next;
      sess.render();
      await app.settle();
    },
    unmount() {
      sess.root = null;
      sess.render();
    },
  };
  return app;
}

/** A change event as a user's typing produces it. */
export const typed = (value: string) => ({ target: { value }, preventDefault: () => undefined });
export const submitEvent = () => ({ preventDefault: () => undefined });
