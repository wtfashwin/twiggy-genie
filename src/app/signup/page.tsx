"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/components/api";
import { AuthShell } from "@/components/auth-shell";
import { DEFAULT_PROFILE, ProfileFields, toProfileBody, type ProfileForm } from "@/components/profile-fields";
import { Button, Card, ErrorNote, Field, Input } from "@/components/ui";

export default function SignupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [profile, setProfile] = useState<ProfileForm>(DEFAULT_PROFILE);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  return (
    <AuthShell
      title="Create your Twiggy account"
      subtitle="Your diet, allergies and budget are enforced on every order, whether you order through Genie or another AI assistant."
      footer={
        <>
          Already have an account?{" "}
          <Link className="font-medium text-orange-700 hover:underline" href="/login">
            Log in
          </Link>
        </>
      }
    >
      <Card className="p-6">
        <form
          className="grid gap-5"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(undefined);
            try {
              await api("/api/auth/signup", { method: "POST", body: { name: name || undefined, email, password, profile: toProfileBody(profile) } });
              router.replace("/chat");
            } catch (err) {
              setError(err instanceof Error ? err.message : "Sign-up failed");
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="Asha" />
            </Field>
            <Field label="Email">
              <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
            </Field>
          </div>
          <Field label="Password" hint="At least 8 characters.">
            <Input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
          <hr className="border-stone-200" />
          <ProfileFields value={profile} onChange={setProfile} />
          {error && <ErrorNote>{error}</ErrorNote>}
          <Button type="submit" disabled={busy}>
            {busy ? "Creating account…" : "Create account"}
          </Button>
        </form>
      </Card>
    </AuthShell>
  );
}
