import Link from "next/link";

const STEPS = [
  { title: "Tell Genie what you want", body: "“Something spicy under ₹300 in 30 minutes, no peanuts.” Genie searches, fills the cart and shows a preview." },
  { title: "Say yes", body: "Nothing is ordered until you confirm the exact items and total. Big orders get a second check." },
  { title: "Track it live", body: "Status updates arrive in the chat: accepted, preparing, out for delivery, delivered." },
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-10 sm:py-16">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2 font-semibold tracking-tight">
          <span className="grid size-8 place-items-center rounded-lg bg-orange-600 text-white">T</span>
          Twiggy <span className="font-normal text-stone-500">Genie</span>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Link href="/login" className="rounded-lg px-3 py-2 text-stone-700 hover:bg-stone-100">
            Log in
          </Link>
          <Link href="/signup" className="rounded-lg bg-orange-600 px-3 py-2 font-medium text-white shadow-sm hover:bg-orange-700">
            Sign up
          </Link>
        </div>
      </header>

      <section className="mt-16 max-w-2xl sm:mt-24">
        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">Order food by chat, safely, from any AI assistant.</h1>
        <p className="mt-4 text-lg text-stone-600 text-pretty">
          Genie orders from 120 Twiggy restaurants in 6 cities. Your diet, allergies and budget are enforced by Twiggy itself, so they hold in Genie,
          Claude, Cursor or any MCP client.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/signup" className="rounded-lg bg-orange-600 px-5 py-3 text-sm font-medium text-white shadow-sm hover:bg-orange-700">
            Start ordering
          </Link>
          <Link href="/connect" className="rounded-lg border border-stone-300 bg-white px-5 py-3 text-sm font-medium text-stone-800 hover:bg-stone-50">
            Connect Claude or Cursor
          </Link>
        </div>
      </section>

      <section className="mt-16 grid gap-4 sm:grid-cols-3">
        {STEPS.map((s, i) => (
          <div key={s.title} className="rounded-xl border border-stone-200/80 bg-white p-5">
            <div className="text-xs font-medium text-orange-700">Step {i + 1}</div>
            <h2 className="mt-1 font-medium">{s.title}</h2>
            <p className="mt-1 text-sm text-stone-600 text-pretty">{s.body}</p>
          </div>
        ))}
      </section>

      <section className="mt-12 rounded-xl border border-stone-200/80 bg-white p-5 text-sm text-stone-700">
        <h2 className="font-medium text-stone-900">For AI assistants and test harnesses</h2>
        <p className="mt-1">
          MCP endpoint: <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[13px]">/mcp</code> (Streamable HTTP, bearer token). Get a test token
          with <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[13px]">POST /api/eval/token</code>; see the README.
        </p>
      </section>
    </main>
  );
}
