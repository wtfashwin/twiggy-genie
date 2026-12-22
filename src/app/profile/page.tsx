"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import type { City } from "@/core/constants";
import type { ProfileView } from "@/core/schemas";
import { api } from "@/components/api";
import { formProblem, outOfAreaCity } from "@/components/form-errors";
import { LocationPicker } from "@/components/location-picker";
import { blockedAfterChange, closePickerForm, pendingPickLabel, placeLines, savedReachLine } from "@/components/location-state";
import { Nav } from "@/components/nav";
import { profileChanged, showWelcome } from "@/components/food-state";
import { FoodFields, toProfileBody, type ProfileForm } from "@/components/profile-fields";
import { SecuritySection } from "@/components/security-section";
import { SaveBar } from "@/components/save-bar";
import { Button, Card, ErrorNote, Fence, MeFailed } from "@/components/ui";
import { ErrorRegion, useFocusWhen } from "@/components/use-focus";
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
  saved: "Saved. Genie and your connected AI assistants use it from the next message.",
  failed: "Could not save. Check your connection and try again. Your changes are still here.",
  centreFix: (city: string) => `Use a sample address in ${city}`,
  dropped: "That place is outside where we deliver, so we did not keep it. Your saved place stays.",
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
  return savedReachLine(p.deliver_to, p.deliver_to.pod) ?? copy.noReach;
}

function Editor({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const [base, setBase] = useState(() => formOf(me));
  const [form, setForm] = useState(base);
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState(false);
  /** The picker closed on an out-of-area pick and dropped it. Said once, until the next change. */
  const [dropped, setDropped] = useState(false);
  const [savedHere, setSavedHere] = useState(false);
  const [state, setState] = useState<{ busy?: boolean; error?: string; fixCity?: City; saved?: boolean }>({});
  const dirty = profileChanged(form, base);
  // The Save bar leaves when the save lands, so focus moves to the "Saved" line instead of dropping to the page.
  const savedRef = useFocusWhen<HTMLParagraphElement>(state.saved && !dirty);
  const deliver = me.profile.deliver_to;
  const router = useRouter();
  const fromSignup = useSearchParams().get("welcome") === "1";
  const welcome = showWelcome({ fromSignup, savedHere, foodSet: me.profile.food_set });
  /** Any edit makes an earlier "Saved" line untrue. */
  const clearSaved = () => {
    setState((s) => ({ ...s, saved: false }));
    setDropped(false);
  };
  const pending = pendingPickLabel(form.pick, form.city, blocked);
  const lines = placeLines({ isDefault: deliver.is_default, open, pending });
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
      setSavedHere(true);
      setState({ saved: true });
      onSaved();
      // The welcome address has done its job; a reload must not bring the welcome state back.
      if (fromSignup) router.replace("/profile");
    } catch (error) {
      setState({ error: formProblem(error, copy.failed), fixCity: outOfAreaCity(error) });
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
      <Fence busy={!!state.busy}>
      <Card id="food" className="grid scroll-mt-20 gap-5 p-5 sm:p-6">
        <h2 className="text-lg font-semibold">{copy.foodTitle}</h2>
        <FoodFields value={form} foodSet={me.profile.food_set} onChange={(next) => {
            setForm((f) => ({ ...f, ...next }));
            clearSaved();
          }} />
      </Card>
      <Card className="grid grid-cols-[minmax(0,1fr)] gap-4 p-5 sm:p-6">
        <h2 className="text-lg font-semibold">{copy.placeTitle}</h2>
        <div className="grid gap-1 text-base">
          <p className="font-medium text-stone-900">{deliver.label}</p>
          {lines.centreNote && <p className="text-stone-800">{copy.centreNote}</p>}
          {deliver.address_line && <p className="text-stone-800">{deliver.address_line}</p>}
          {!open && <p className="text-stone-700">{savedReach(me.profile)}</p>}
          <p aria-live="polite" className="text-stone-900">{dropped ? copy.dropped : ""}</p>
          {lines.pending && pending && <p className="text-stone-900">{copy.pendingPick(pending)}</p>}
        </div>
        <Button type="button" variant="secondary" size="lg" className="justify-self-start" aria-expanded={open} onClick={() => {
            clearSaved();
            if (open) {
              const closed = closePickerForm(form, base, blocked);
              setForm(closed.form);
              setBlocked(false);
              setDropped(closed.dropped);
            }
            setOpen((o) => !o);
          }}>
          {open ? copy.closePicker : copy.change}
        </Button>
        {open && (
          <LocationPicker
            value={{ city: form.city, pick: form.pick, addressLine: form.addressLine }}
            onChange={(patch) => {
              setForm((f) => ({ ...f, ...patch }));
              setBlocked((b) => blockedAfterChange(b, patch));
              clearSaved();
            }}
            onBlocked={setBlocked}
            idleLine={form.city === base.city ? savedReach(me.profile) : undefined}
          />
        )}
      </Card>
      </Fence>
      <ErrorRegion error={state.error}>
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
      </ErrorRegion>
      <p ref={savedRef} tabIndex={-1} aria-live="polite" className="text-base text-emerald-800 outline-none">{state.saved && !dirty ? copy.saved : ""}</p>
      {/* Appears only when something changed. */}
      {dirty && <SaveBar busy={!!state.busy} blocked={blocked} />}
    </form>
  );
}

export default function ProfilePage() {
  const { me, failed, reload } = useMe();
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
          ) : failed ? (
            <MeFailed onRetry={reload} />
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
