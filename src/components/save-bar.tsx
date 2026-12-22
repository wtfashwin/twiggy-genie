import { Button } from "./ui";

const copy = { save: "Save changes", saving: "Saving…" };

/** Sticks to the bottom and clears the home bar on notched phones. Save waits while a save runs or the place is out of area. */
export function SaveBar({ busy, blocked }: { busy: boolean; blocked: boolean }) {
  return (
    <div className="sticky bottom-0 -mx-4 border-t border-stone-200 bg-[#fbf8f4]/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur">
      <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy || blocked} aria-busy={busy}>
        {busy ? copy.saving : copy.save}
      </Button>
    </div>
  );
}
