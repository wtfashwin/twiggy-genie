"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { shouldRefocus } from "./location-state";

/** Moves focus to `node` when `when` is truthy. Split out so the rule can be tested without a browser. */
export function focusWhen(node: { focus(): void } | null | undefined, when: unknown): void {
  if (when && node) node.focus();
}

/** A ref that takes focus each time `when` turns truthy, for the first problem or a finished save. */
export function useFocusWhen<T extends HTMLElement>(when: unknown) {
  const ref = useRef<T>(null);
  useEffect(() => focusWhen(ref.current, when), [when]);
  return ref;
}

/** A ref for the button that opens a group: it takes focus back when the group closes, so keyboard users do not drop to the page body. */
export function useRefocusOnClose<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T>(null);
  const was = useRef(false);
  useEffect(() => {
    if (shouldRefocus(was.current, open)) ref.current?.focus();
    was.current = open;
  }, [open]);
  return ref;
}

/** The one place errors appear: an alert that takes focus when `error` is set, so a keyboard or screen reader user lands on it. */
export function ErrorRegion({ error, children }: { error: unknown; children: ReactNode }) {
  const ref = useFocusWhen<HTMLDivElement>(error);
  return (
    <div ref={ref} tabIndex={-1} role="alert" className="grid gap-2 outline-none">
      {children}
    </div>
  );
}
