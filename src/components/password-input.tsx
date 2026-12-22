"use client";

import { useId, useState, type ComponentProps } from "react";

import { Input } from "./ui";

/** Password field with a show/hide toggle. The toggle is type="button" so it never submits the form. The label stays fixed: aria-pressed carries the state, so a flipping label would read as a contradiction. */
export function PasswordField({ label, hint, ...props }: { label: string; hint?: string } & Omit<ComponentProps<"input">, "type">) {
  const id = useId();
  const hintId = `${id}-hint`;
  const [shown, setShown] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      {/* A real htmlFor label, not Field: a button inside a <label> would muddy the input's accessible name. */}
      <label htmlFor={id} className="text-base font-medium text-stone-800">
        {label}
      </label>
      <div className="relative">
        <Input id={id} type={shown ? "text" : "password"} autoCapitalize="none" spellCheck={false} className="w-full pr-16" aria-describedby={hint ? hintId : undefined} {...props} />
        <button
          type="button"
          aria-pressed={shown}
          aria-label="Show password"
          onClick={() => setShown((s) => !s)}
          className="absolute inset-y-0 right-0 flex min-w-12 items-center justify-center rounded-r-lg px-2 text-base font-medium text-stone-700 transition-colors hover:text-stone-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-orange-500"
        >
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {hint && <span id={hintId} className="text-base text-stone-700">{hint}</span>}
    </div>
  );
}
