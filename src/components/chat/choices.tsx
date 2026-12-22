"use client";

import type { Alternatives, Choice } from "@/core/alternatives";

import { Button, Card, inr } from "../ui";

/** "Other choices" under a preview: the runner-ups for the one dish, each a tap away. */
export function Choices({ choices, onPick }: { choices: Alternatives; onPick: (choice: Choice) => void }) {
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-stone-100 px-4 py-2 text-base font-medium text-stone-800">Other choices</div>
      <ul className="divide-y divide-stone-100 px-4 text-base">
        {choices.options.map((o) => (
          <li key={o.dish_id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate">{o.name}</div>
              <div className="text-base text-stone-500">
                {o.restaurant_name} · <span className="tabular">{inr(o.price_inr)}</span> · ★ {o.rating} · ~{o.eta_minutes} min · spice {o.spice_level}/5
              </div>
            </div>
            <Button size="sm" variant="secondary" onClick={() => onPick(o)}>
              Pick this instead
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
