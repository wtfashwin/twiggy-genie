import Link from "next/link";

const STEPS = [
  { title: "Tell Genie what you want", body: "Ask in plain words. Genie searches, fills the cart and shows you a preview." },
  { title: "Say yes", body: "Nothing is ordered until you confirm the exact items and total. Big orders get a second check." },
  { title: "Track it live", body: "Updates arrive in the chat: accepted, preparing, out for delivery, delivered." },
];

const button = "inline-flex h-12 w-full items-center justify-center rounded-xl px-6 text-base font-semibold whitespace-nowrap transition-colors sm:w-auto";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-5 pb-16 sm:px-8">
      <header className="flex h-20 items-center justify-between">
        <div className="flex items-center gap-2.5 text-lg font-bold tracking-tight sm:text-xl">
          <span className="grid size-9 place-items-center rounded-xl bg-orange-600 text-lg text-white">T</span>
          Twiggy <span className="font-medium text-stone-500">Genie</span>
        </div>
        <nav className="flex items-center gap-1 sm:gap-2">
          <Link href="/login" className="inline-flex h-11 items-center rounded-xl px-3 text-base font-medium whitespace-nowrap text-stone-700 sm:px-4 hover:bg-stone-100">
            Log in
          </Link>
          <Link href="/signup" className="inline-flex h-11 items-center rounded-xl bg-orange-600 px-4 text-base font-semibold whitespace-nowrap text-white hover:bg-orange-700 sm:px-5">
            Sign up
          </Link>
        </nav>
      </header>

      <section className="grid items-center gap-12 py-14 sm:py-20 lg:grid-cols-2 lg:gap-16">
        <div>
          <h1 className="text-5xl font-extrabold leading-[1.05] tracking-tight text-balance sm:text-6xl">
            Order food by chat. <span className="text-orange-600">Safely.</span>
          </h1>
          <p className="mt-6 max-w-xl text-xl leading-relaxed text-stone-600 text-pretty">
            Genie orders from 120 Twiggy restaurants in 6 cities. Your diet, allergies and budget hold everywhere: in Genie, Claude, Cursor or any AI assistant.
          </p>
          <div className="mt-10 flex flex-wrap gap-3">
            <Link href="/signup" className={`${button} bg-orange-600 text-white hover:bg-orange-700`}>
              Start ordering
            </Link>
            <Link href="/connect" className={`${button} bg-white text-stone-900 ring-1 ring-stone-300 ring-inset hover:bg-stone-50`}>
              Connect Claude or Cursor
            </Link>
          </div>
        </div>

        <ChatPreview />
      </section>

      <section className="grid gap-5 sm:grid-cols-3">
        {STEPS.map((s, i) => (
          <div key={s.title} className="rounded-2xl bg-white p-7 ring-1 ring-stone-200">
            <div className="grid size-10 place-items-center rounded-full bg-orange-100 text-lg font-bold text-orange-700">{i + 1}</div>
            <h2 className="mt-5 text-xl font-bold tracking-tight">{s.title}</h2>
            <p className="mt-2 text-base leading-relaxed text-stone-600 text-pretty">{s.body}</p>
          </div>
        ))}
      </section>

      <footer className="mt-16 border-t border-stone-200 pt-8 text-base text-stone-600">
        <span className="font-semibold text-stone-900">For developers:</span> MCP endpoint{" "}
        <code className="rounded-md bg-stone-200/60 px-1.5 py-0.5 font-mono text-[15px] text-stone-800">/mcp</code> (Streamable HTTP, bearer token). Test token:{" "}
        <code className="rounded-md bg-stone-200/60 px-1.5 py-0.5 font-mono text-[15px] text-stone-800">POST /api/eval/token</code>.
      </footer>
    </main>
  );
}

/** A still picture of one order in the chat, so a visitor sees the product before signing up. */
function ChatPreview() {
  return (
    <div aria-hidden className="mx-auto w-full max-w-md rounded-3xl bg-white p-6 shadow-xl ring-1 shadow-stone-900/5 ring-stone-200 lg:mr-0">
      <div className="flex justify-end">
        <p className="max-w-[85%] rounded-2xl rounded-br-md bg-orange-600 px-4 py-3 text-base text-pretty text-white">
          Something spicy under ₹300 in 30 minutes, no peanuts.
        </p>
      </div>
      <div className="mt-4 max-w-[90%] rounded-2xl rounded-bl-md bg-stone-100 px-4 py-3 text-base text-pretty text-stone-800">
        Found one that fits. Shall I place it?
      </div>
      <div className="mt-4 rounded-2xl p-4 ring-1 ring-stone-200">
        <div className="flex items-baseline justify-between text-base">
          <span className="font-semibold">Chilli Paneer</span>
          <span className="tabular font-semibold">₹229</span>
        </div>
        <div className="mt-1 text-sm text-stone-500">Veg · peanut-free · about 28 min</div>
        <div className="mt-4 flex h-11 items-center justify-center rounded-xl bg-orange-600 text-base font-semibold text-white">Yes, order it</div>
      </div>
    </div>
  );
}
