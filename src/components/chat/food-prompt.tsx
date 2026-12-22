import Link from "next/link";

import { Badge } from "@/components/ui";

const DIET_LABEL: Record<string, string> = { veg: "Vegetarian", eggetarian: "Eggetarian", jain: "Jain", nonveg: "Non-veg" };


const copy = {
  text: "Set your diet and allergies so Genie never suggests something you can't eat.",
  href: "/profile#food",
};

/** One line above the message box while the user has not chosen food yet. Renders nothing once it is set. */
export function FoodPrompt({ foodSet }: { foodSet: boolean }) {
  if (foodSet) return null;
  return (
    <p className="border-t border-stone-200 bg-orange-50 px-4 py-2 text-base text-stone-900">
      <Link href={copy.href} className="inline-flex min-h-11 items-center underline decoration-orange-700 underline-offset-2 hover:text-orange-900 focus-visible:outline-2 focus-visible:outline-orange-700">
        {copy.text}
      </Link>
    </p>
  );
}

/** The sidebar diet badge. Food not set yet shows as such, never as a guessed diet. */
export function DietBadge({ foodSet, diet }: { foodSet: boolean; diet: string }) {
  return <Badge tone={foodSet ? "green" : "neutral"}>{foodSet ? (DIET_LABEL[diet] ?? diet) : "Diet not set yet"}</Badge>;
}
