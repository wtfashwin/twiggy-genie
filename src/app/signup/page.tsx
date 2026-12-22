"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/components/api";
import { AuthShell } from "@/components/auth-shell";
import { DEFAULT_PROFILE, ProfileFields, toProfileBody, type ProfileForm } from "@/components/profile-fields";
import { PasswordField } from "@/components/password-input";
import { Button, Card, ErrorNote, Field, Input } from "@/components/ui";
import { suggestEmailFix } from "@/core/email";

export default function SignupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [emailFix, setEmailFix] = useState<string>();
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
      <Card className="p-5 sm:p-6">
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
          <section aria-labelledby="acct" className="grid gap-4">
            <div>
              <h2 id="acct" className="text-sm font-semibold">Your account</h2>
              <p className="text-xs text-stone-500">How you log in.</p>
            </div>
            <Field label="Name (optional)">
              <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="Asha" />
            </Field>
            <div className="grid gap-1.5">
              <Field label="Email">
                <Input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setEmailFix(undefined);
                  }}
                  onBlur={() => setEmailFix(suggestEmailFix(email))}
                  autoComplete="email"
                />
              </Field>
              <div aria-live="polite">
                {emailFix && (
                  <p className="flex flex-wrap items-center gap-x-3 text-base text-stone-700">
                    <span>Did you mean {emailFix}?</span>
                    <button
                      type="button"
                      className="inline-flex min-h-11 items-center rounded-lg px-3 font-medium text-orange-800 underline hover:bg-orange-50 focus-visible:outline-2 focus-visible:outline-orange-600"
                      onClick={() => {
                        setEmail(emailFix);
                        setEmailFix(undefined);
                      }}
                    >
                      Use {emailFix}
                    </button>
                  </p>
                )}
              </div>
            </div>
            <PasswordField label="Password" hint="At least 8 characters." required minLength={8} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </section>
          <hr className="border-stone-200" />
          <section aria-labelledby="food" className="grid gap-4">
            <div>
              <h2 id="food" className="text-sm font-semibold">Your food profile</h2>
              <p className="text-xs text-stone-500">Twiggy applies this to every order. You can change it later.</p>
            </div>
            <ProfileFields value={profile} onChange={setProfile} />
          </section>
          <div role="alert" className="min-h-10">
            {error && <ErrorNote>{error}</ErrorNote>}
          </div>
          <Button type="submit" disabled={busy} aria-busy={busy}>
            {busy ? "Creating account…" : "Create account"}
          </Button>
        </form>
      </Card>
    </AuthShell>
  );
}
