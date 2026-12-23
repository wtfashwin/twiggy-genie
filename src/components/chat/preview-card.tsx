"use client";

import type { Preview } from "@/core/schemas";

import { Badge, Button, Card, inr } from "../ui";

/** `stale` means the cart changed after this summary, so its buttons and totals no longer match. */
export function PreviewCard({ preview, active, stale = false, onConfirm, onEdit }: { preview: Preview; active: boolean; stale?: boolean; onConfirm: () => void; onEdit: () => void }) {
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-stone-100 bg-orange-50/60 px-4 py-2.5">
        <div className="text-base font-medium text-stone-800">Order preview · {preview.restaurant.name}</div>
        {preview.requires_reconfirmation && <Badge tone="amber">needs a second yes</Badge>}
      </div>
      <ul className="divide-y divide-stone-100 px-4 text-base">
        {preview.items.map((item) => (
          <li key={item.dish_id} className="flex items-baseline gap-3 py-2">
            <span className="tabular w-8 shrink-0 text-stone-600">{item.qty}×</span>
            <span className="flex-1">
              {item.name}
            </span>
            <span className="tabular text-stone-700">{inr(item.line_total_inr)}</span>
          </li>
        ))}
      </ul>
      <div className="grid gap-1 border-t border-stone-100 px-4 py-3 text-base text-stone-600">
        <div className="flex justify-between text-base font-semibold text-stone-900">
          <span>Total</span>
          <span className="tabular">{inr(preview.total_inr)}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="whitespace-nowrap">Arrives in</span>
          <span className="tabular text-right">
            ~{preview.eta.total_minutes} min ({preview.eta.prep_minutes} prep + {preview.eta.travel_minutes} travel, {preview.eta.distance_km} km)
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="whitespace-nowrap">Deliver to</span>
          <span className="text-right">{preview.deliver_to.label}</span>
        </div>
        {preview.warnings.map((w) => (
          <p key={w} className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-base text-amber-800">
            {w}
          </p>
        ))}
      </div>
      {stale && (
        <p className="border-t border-stone-100 bg-amber-50 px-4 py-3 text-base text-amber-800">
          Your cart changed. Ask Genie for a new summary.
        </p>
      )}
      {active && !stale && (
        <div className="flex gap-2 border-t border-stone-100 px-4 py-3">
          <Button size="sm" onClick={onConfirm}>
            Yes, place order
          </Button>
          <Button size="sm" variant="secondary" onClick={onEdit}>
            Change something
          </Button>
        </div>
      )}
    </Card>
  );
}
