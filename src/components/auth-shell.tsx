import Link from "next/link";
import type { ReactNode } from "react";

export function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle: string; children: ReactNode; footer: ReactNode }) {
  return (
    <main className="flex flex-1 items-start justify-center px-4 py-12 sm:py-20">
      <div className="w-full max-w-xl">
        <Link href="/" className="mb-8 flex items-center gap-2 font-semibold tracking-tight">
          <span className="grid size-8 place-items-center rounded-lg bg-orange-600 text-white">T</span>
          Twiggy <span className="font-normal text-stone-500">Genie</span>
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
        <p className="mt-1 text-sm text-stone-600 text-pretty">{subtitle}</p>
        <div className="mt-6">{children}</div>
        <p className="mt-6 text-sm text-stone-600">{footer}</p>
      </div>
    </main>
  );
}
