"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";

import type { City } from "@/core/constants";
import type { ProfileView } from "@/core/schemas";
import { api } from "@/components/api";
import { outOfAreaCity } from "@/components/form-errors";
import { LocationPicker } from "@/components/location-picker";
import { isCentreLabel, pickLabel, reachLine } from "@/components/location-state";
import { Nav } from "@/components/nav";
import { profileChanged } from "@/components/food-state";
import { FoodFields, toProfileBody, type ProfileForm } from "@/components/profile-fields";
import { SecuritySection } from "@/components/security-section";
import { Button, Card, ErrorNote } from "@/components/ui";
import { useMe, type Me } from "@/components/use-me";

const copy = {
  title: "Profile",
  loading: "Loading your profile…",
  welcome: "Tell us what you eat and where to deliver. It takes 20 seconds.",
  foodTitle: "Your food",
  placeTitle: "Where should we deliver?",
  change: "Change place",
  closePicker: "Done choosing",
  centreNote: "This is the middle of the city, not your own spot yet. Tap Change place to set it.",
  noReach: "We could not work out what delivers here yet.",
  save: "Save changes",
  saving: "Saving…",
  saved: "Saved. Genie and your connected AI assistants use it from the next message.",
  failed: "Could not save. Check your connection and try again. Your changes are still here.",
  centreFix: (city: string) => `Use ${city} city centre`,
  pendingPick: (label: string) => `New place, saved when you tap Save: ${label}`,
};

function formOf(me: Me): ProfileForm {
  const p = me.profile;
  return {
    // Food not set yet stays empty: the page never shows a guessed diet.
    diet: p.food_set ? p.diet : "",
    allergens: [...p.allergens],
    custom: [...p.untracked_allergens],
    city: p.city as City,
    budget: p.budget_inr === undefined ? "" : String(p.budget_inr),
    addressLine: p.deliver_to.address_line ?? "",
  };
}

/** The saved reach line, from the pod the server worked out when the place was saved. */
function savedReach(p: ProfileView): string {
  const pod = p.deliver_to.pod;
  if (!pod) return copy.noReach;
  return reachLine({ serviceable: true, city: p.deliver_to.city, restaurants_in_reach: pod.restaurants_in_reach, nearest_restaurant: pod.nearest_restaurant, fastest_eta_min: pod.fastest_eta_min });
}

function Editor({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const [base, setBase] = useState(() => formOf(me));
  const [form, setForm] = useState(base);
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [state, setState] = useState<{ busy?: boolean; error?: string; fixCity?: City; saved?: boolean }>({});
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.error) alertRef.current?.focus();
  }, [state.error]);
  const dirty = profileChanged(form, base);
  const deliver = me.profile.deliver_to;
  const welcome = (useSearchParams().get("welcome") === "1" && !state.saved) || !me.profile.food_set;
  useEffect(() => {
    if (window.location.hash === "#food") document.getElementById("food")?.scrollIntoView();
  }, []);

  async function save(next: ProfileForm) {
    setState({ busy: true });
    try {
      const view = await api<ProfileView>("/api/profile", { method: "PUT", body: toProfileBody(next, base.addressLine) });
      const fresh = formOf({ ...me, profile: view });
      setBase(fresh);
      setForm(fresh);
      setOpen(false);
      setState({ saved: true });
      onSaved();
    } catch (error) {
      setState({ error: error instanceof Error ? error.message : copy.failed, fixCity: outOfAreaCity(error) });
    }
  }

  return (
    <form
      id="profile-form"
      className="grid grid-cols-[minmax(0,1fr)] gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        void save(form);
      }}
    >
      {welcome && <p className="rounded-xl bg-orange-50 px-4 py-3 text-base text-stone-900 ring-1 ring-inset ring-orange-700/20">{copy.welcome}</p>}
      <Card id="food" className="grid scroll-mt-20 gap-5 p-5 sm:p-6">
        <h2 className="text-lg font-semibold">{copy.foodTitle}</h2>
        <FoodFields value={form} foodSet={me.profile.food_set} onChange={(next) => {
            setForm((f) => ({ ...f, ...next }));
            setState((s) => ({ ...s, saved: false }));
          }} />
      </Card>
      <Card className="grid grid-cols-[minmax(0,1fr)] gap-4 p-5 sm:p-6">
        <h2 className="text-lg font-semibold">{copy.placeTitle}</h2>
        <div className="grid gap-1 text-base">
          <p className="font-medium text-stone-900">{deliver.label}</p>
          {isCentreLabel(deliver.label, deliver.city) && <p className="text-stone-800">{copy.centreNote}</p>}
          {deliver.address_line && <p className="text-stone-800">{deliver.address_line}</p>}
          {!open && <p className="text-stone-700">{savedReach(me.profile)}</p>}
          {form.pick && <p className="text-stone-900">{copy.pendingPick(pickLabel(form.pick, form.city))}</p>}
        </div>
        <Button type="button" variant="secondary" size="lg" className="justify-self-start" aria-expanded={open} onClick={() => {
            setOpen((o) => !o);
            setState((s) => ({ ...s, saved: false }));
          }}>
          {open ? copy.closePicker : copy.change}
        </Button>
        {open && (
          <LocationPicker
            value={{ city: form.city, pick: form.pick, addressLine: form.addressLine }}
            onChange={(patch) => {
              setForm((f) => ({ ...f, ...patch }));
              setState((s) => ({ ...s, saved: false }));
            }}
            onBlocked={setBlocked}
            idleLine={form.city === base.city ? savedReach(me.profile) : undefined}
          />
        )}
      </Card>
      <div ref={alertRef} tabIndex={-1} role="alert" className="grid gap-2 outline-none">
        {state.error && <ErrorNote>{state.error}</ErrorNote>}
        {state.fixCity && (
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="justify-self-start"
            onClick={() => {
              const next: ProfileForm = { ...form, city: state.fixCity!, pick: { source: "centre" } };
              setForm(next);
              void save(next);
            }}
          >
            {copy.centreFix(state.fixCity)}
          </Button>
        )}
      </div>
      <p aria-live="polite" className="text-base text-emerald-800">{state.saved && !dirty ? copy.saved : ""}</p>
      {/* Appears only when something changed. Sticks to the bottom and clears the home bar on notched phones. */}
      {dirty && (
        <div className="sticky bottom-0 -mx-4 border-t border-stone-200 bg-[#fbf8f4]/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur">
          <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={state.busy || blocked} aria-busy={state.busy}>
            {state.busy ? copy.saving : copy.save}
          </Button>
        </div>
      )}
    </form>
  );
}

export default function ProfilePage() {
  const { me, reload } = useMe();
  return (
    <>
      <Nav name={me?.account.name} />
      <main className="mx-auto w-full max-w-3xl px-4 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))]">
        <h1 className="text-2xl font-semibold tracking-tight">{copy.title}</h1>
        <p className="mt-1 text-base text-stone-700">{me?.account.email}</p>
        <div className="mt-6">
          {me ? (
            <Suspense>
              <Editor me={me} onSaved={reload} />
            </Suspense>
          ) : (
            <div role="status" aria-label={copy.loading} className="grid gap-3">
              <div className="h-32 animate-pulse rounded-xl bg-stone-200/70" />
              <div className="h-48 animate-pulse rounded-xl bg-stone-200/70" />
            </div>
          )}
        </div>
        {me && <SecuritySection />}
      </main>
    </>
  );
}
