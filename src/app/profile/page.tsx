"use client";

import { useState } from "react";

import type { City } from "@/core/constants";
import { api } from "@/components/api";
import { Nav } from "@/components/nav";
import { localityFromLabel, ProfileFields, toProfileBody, type ProfileForm } from "@/components/profile-fields";
import { Button, Card, ErrorNote } from "@/components/ui";
import { useMe, type Me } from "@/components/use-me";

function formOf(me: Me): ProfileForm {
  const p = me.profile;
  return {
    diet: p.diet,
    allergens: [...p.allergens],
    city: p.city as City,
    locality: localityFromLabel(p.city as City, p.deliver_to.label),
    budget: p.budget_inr === undefined ? "" : String(p.budget_inr),
  };
}

function Editor({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const [form, setForm] = useState(() => formOf(me));
  const [state, setState] = useState<{ busy?: boolean; error?: string; saved?: boolean }>({});
  return (
    <Card className="p-6">
      <form
        className="grid gap-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setState({ busy: true });
          try {
            await api("/api/profile", { method: "PUT", body: toProfileBody(form) });
            setState({ saved: true });
            onSaved();
          } catch (error) {
            setState({ error: error instanceof Error ? error.message : "Could not save" });
          }
        }}
      >
        <ProfileFields value={form} onChange={setForm} />
        {state.error && <ErrorNote>{state.error}</ErrorNote>}
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={state.busy}>
            {state.busy ? "Saving…" : "Save profile"}
          </Button>
          {state.saved && <span className="text-sm text-emerald-700">Saved. Genie and your MCP clients use it from the next message.</span>}
        </div>
      </form>
    </Card>
  );
}

export default function ProfilePage() {
  const { me, reload } = useMe();
  return (
    <>
      <Nav name={me?.account.name} />
      <main className="mx-auto w-full max-w-3xl px-4 py-8">
        <h1 className="text-xl font-semibold tracking-tight">Profile</h1>
        <p className="mt-1 text-sm text-stone-600">{me?.account.email}</p>
        <div className="mt-6">{me ? <Editor me={me} onSaved={reload} /> : <p className="text-sm text-stone-500">Loading…</p>}</div>
      </main>
    </>
  );
}
