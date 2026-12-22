import type { ComponentProps, HTMLAttributes, ReactNode } from "react";

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

const BUTTON = {
  primary: "bg-orange-700 text-white hover:bg-orange-800 shadow-sm",
  secondary: "bg-white text-stone-800 border border-stone-500 hover:bg-stone-50",
  ghost: "text-stone-700 hover:bg-stone-100",
  danger: "bg-white text-red-700 border border-red-700 hover:bg-red-50",
};

export function Button({
  variant = "primary",
  size = "md",
  className,
  ...props
}: ComponentProps<"button"> & { variant?: keyof typeof BUTTON; size?: "sm" | "md" | "lg" }) {
  return (
    <button
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-[background-color,transform] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700",
        "min-h-11 text-base", size === "sm" ? "px-3" : size === "lg" ? "px-5" : "px-4",
        BUTTON[variant],
        className,
      )}
      {...props}
    />
  );
}

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-xl border border-stone-200/80 bg-white shadow-[0_1px_2px_rgba(28,25,23,0.04)]", className)} {...props} />;
}

const BADGE = {
  neutral: "bg-stone-100 text-stone-700",
  green: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
  red: "bg-red-50 text-red-700 ring-red-600/15",
  amber: "bg-amber-50 text-amber-800 ring-amber-600/20",
  orange: "bg-orange-50 text-orange-700 ring-orange-600/15",
  blue: "bg-sky-50 text-sky-700 ring-sky-600/15",
};

export function Badge({ tone = "neutral", className, children }: { tone?: keyof typeof BADGE; className?: string; children: ReactNode }) {
  return <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-base font-medium ring-1 ring-inset ring-stone-500/10", BADGE[tone], className)}>{children}</span>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-base font-medium text-stone-800">{label}</span>
      {children}
      {hint && <span className="text-base text-stone-700">{hint}</span>}
    </label>
  );
}

/** A labelled group of buttons. A <label> would forward clicks on its text to the first button. */
export function Group({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-base font-medium text-stone-800">{label}</legend>
      {children}
      {hint && <span className="text-base text-stone-700">{hint}</span>}
    </fieldset>
  );
}

/** Locks every field inside while a save runs, so what is typed in the meantime cannot be lost to the reply. */
export function Fence({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <fieldset disabled={busy} className="m-0 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 border-0 p-0">
      {children}
    </fieldset>
  );
}

const CONTROL = "h-11 rounded-lg border border-stone-500 bg-white px-3 text-base text-stone-900 placeholder:text-stone-500 focus:border-orange-600 focus:outline-none focus:ring-2 focus:ring-orange-600/40";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(CONTROL, className)} {...props} />;
}

export function Select({ className, ...props }: ComponentProps<"select">) {
  return <select className={cn(CONTROL, "pr-8", className)} {...props} />;
}

export function inr(n: number): string {
  return `₹${n.toLocaleString("en-IN")}`;
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <p className="rounded-lg bg-red-50 px-3 py-2 text-base text-red-700 ring-1 ring-inset ring-red-600/15">{children}</p>;
}

/** Shown when the account call fails for a reason other than being signed out: say what to do, and let the person retry. */
export function MeFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="grid justify-items-start gap-3">
      <ErrorNote>We could not load your account. Check your connection and try again.</ErrorNote>
      <Button type="button" variant="secondary" size="lg" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
