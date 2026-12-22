import Link from "next/link";
import type { ReactNode } from "react";

import { Badge } from "./ui";

const PROMISES = [
  "Your diet and allergies are enforced by Twiggy itself, not by the AI.",
  "Nothing is ordered until you say yes to the exact items and total.",
  "Track the order live, right in the chat.",
];

function Logo({ onDark = false }: { onDark?: boolean }) {
  return (
    <Link href="/" className="inline-flex min-h-11 items-center gap-2 font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700">
      <span className={`grid size-8 place-items-center rounded-lg ${onDark ? "bg-white text-orange-700" : "bg-orange-600 text-white"}`}>T</span>
      <span>
        Twiggy <span className={`font-normal ${onDark ? "text-white" : "text-stone-500"}`}>Genie</span>
      </span>
    </Link>
  );
}

/** Static picture of one Genie exchange. Decorative only: hidden from assistive tech and the tab order. */
function ChatMock() {
  return (
    <div aria-hidden="true" inert className="rounded-xl bg-white p-4 text-stone-900 shadow-lg shadow-orange-900/20">
      <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-stone-100 px-3 py-2 text-sm">Veg dinner for two under ₹600, no peanuts.</p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <Badge tone="blue">search_restaurants</Badge>
        <Badge tone="blue">preview_order</Badge>
      </div>
      <div className="mt-3 rounded-lg border border-stone-200 p-3 text-sm">
        <p className="font-medium">Order preview</p>
        <div className="mt-1.5 flex justify-between text-stone-600">
          <span>Paneer tikka x1</span>
          <span className="tabular-nums">₹320</span>
        </div>
        <div className="flex justify-between text-stone-600">
          <span>Veg biryani x1</span>
          <span className="tabular-nums">₹240</span>
        </div>
        <div className="mt-1.5 flex justify-between border-t border-stone-200 pt-1.5 font-medium">
          <span>Total</span>
          <span className="tabular-nums">₹560</span>
        </div>
        <span className="mt-3 flex h-10 items-center justify-center rounded-lg bg-orange-600 text-sm font-medium text-white shadow-sm">Yes, place order</span>
      </div>
    </div>
  );
}

export function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer: ReactNode }) {
  return (
    <main className="flex flex-1 flex-col lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      {/* orange-700, not 600: white small text on orange-600 measures 3.6:1, under the 4.5:1 WCAG AA minimum. */}
      <aside className="hidden flex-col justify-between gap-10 bg-orange-700 p-12 text-white lg:flex">
        <Logo onDark />
        <div className="mx-auto grid w-full max-w-md gap-8">
          <h2 className="text-3xl font-semibold tracking-tight text-balance">Order food by chat. You stay in control.</h2>
          <ChatMock />
          <ul className="grid gap-2 text-sm text-white">
            {PROMISES.map((p) => (
              <li key={p} className="flex gap-2">
                <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-white" />
                {p}
              </li>
            ))}
          </ul>
        </div>
        <span />
      </aside>
      <div className="flex items-start justify-center px-4 py-4 sm:py-10 lg:items-center lg:py-12">
        <div className="w-full max-w-md">
          <div className="lg:hidden">
            <Logo />
          </div>
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-balance lg:mt-0">{title}</h1>
          <p className="mt-1 text-sm text-stone-600 text-pretty">{subtitle}</p>
          <div className="mt-5">{children}</div>
          <p className="mt-5 text-base text-stone-600">{footer}</p>
        </div>
      </div>
    </main>
  );
}
