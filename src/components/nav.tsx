"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { api } from "./api";
import { cn } from "./ui";

const LINKS = [
  { href: "/chat", label: "Genie" },
  { href: "/orders", label: "Orders" },
  { href: "/connect", label: "Connect an AI" },
  { href: "/profile", label: "Profile" },
];

export function Nav({ name }: { name?: string | null }) {
  const pathname = usePathname();
  const router = useRouter();
  return (
    <header className="z-20 sm:sticky sm:top-0 border-b border-stone-200/80 bg-[#fbf8f4]/90 backdrop-blur">
      <div className="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1">
        <Link href="/chat" className="flex min-h-11 items-center gap-2 font-semibold tracking-tight text-stone-900">
          <span className="grid size-7 place-items-center rounded-lg bg-orange-700 text-base text-white">T</span>
          Twiggy <span className="font-normal text-stone-600">Genie</span>
        </Link>
        <nav className="flex items-center gap-1 text-base sm:ml-2 sm:border-l sm:border-stone-300 sm:pl-4">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={cn("inline-flex min-h-11 items-center rounded-md px-2.5 text-stone-700 transition-colors hover:bg-stone-100 hover:text-stone-900", pathname === l.href && "bg-stone-100 text-stone-900")}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-base text-stone-700">
          {name && <span className="hidden sm:inline">{name}</span>}
          <button
            className="min-h-11 rounded-md px-2.5 hover:bg-stone-100"
            onClick={async () => {
              await api("/api/auth/logout", { method: "POST" });
              router.replace("/login");
            }}
          >
            Log out
          </button>
        </div>
      </div>
    </header>
  );
}
