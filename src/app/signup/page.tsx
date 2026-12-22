"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { api } from "@/components/api";
import { AuthShell } from "@/components/auth-shell";
import { isEmailTaken, loginHref, outOfAreaCity } from "@/components/form-errors";
import { LocationPicker } from "@/components/location-picker";
import { DEFAULT_PROFILE, ProfileFields, toProfileBody, type ProfileForm } from "@/components/profile-fields";
import { PasswordField } from "@/components/password-input";
import { Button, Card, ErrorNote, Field, Input } from "@/components/ui";
import { suggestEmailFix } from "@/core/email";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, type City } from "@/core/constants";

const copy = {
  title: "Create your Twiggy account",
  subtitle: "Your diet, allergies and budget are checked on every order, whether you order through Genie or another AI assistant.",
  accountTitle: "Your account",
  accountHint: "How you log in.",
  name: "Name (optional)",
  email: "Email",
  emailFix: (fixed: string) => `Did you mean ${fixed}?`,
  useFix: (fixed: string) => `Use ${fixed}`,
  password: "Password",
  passwordRule: `Use ${PASSWORD_MIN_LENGTH} or more characters.`,
  foodTitle: "Your food profile",
  foodHint: "Twiggy applies this to every order. You can change it later.",
  placeTitle: "Your delivery place",
  placeHint: "You can skip this. We start from your city centre and you can change it any time.",
  create: "Create account",
  creating: "Creating account…",
  failed: "Sign-up did not work. Check your connection and try again.",
  loginInstead: "Log in instead",
  centreFix: (city: string) => `Use ${city} city centre`,
  haveAccount: "Already have an account?",
  login: "Log in",
};

export default function SignupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [emailFix, setEmailFix] = useState<string>();
  const [password, setPassword] = useState("");
  const [profile, setProfile] = useState<ProfileForm>(DEFAULT_PROFILE);
  const [error, setError] = useState<{ message: string; taken?: boolean; fixCity?: City }>();
  const [busy, setBusy] = useState(false);
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) alertRef.current?.focus();
  }, [error]);

  async function submit(form: ProfileForm) {
    setBusy(true);
    setError(undefined);
    try {
      await api("/api/auth/signup", { method: "POST", body: { name: name || undefined, email, password, profile: toProfileBody(form) } });
      router.replace("/chat");
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : copy.failed, taken: isEmailTaken(err), fixCity: outOfAreaCity(err) });
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title={copy.title}
      subtitle={copy.subtitle}
      footer={
        <>
          {copy.haveAccount}{" "}
          <Link className="inline-flex min-h-11 items-center font-medium text-orange-800 underline" href="/login">
            {copy.login}
          </Link>
        </>
      }
    >
      <Card className="p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-6">
        <form
          className="grid gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(profile);
          }}
        >
          <section aria-labelledby="acct" className="grid gap-4">
            <div>
              <h2 id="acct" className="text-lg font-semibold">{copy.accountTitle}</h2>
              <p className="text-base text-stone-700">{copy.accountHint}</p>
            </div>
            <Field label={copy.name}>
              <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" autoCapitalize="words" />
            </Field>
            <div className="grid gap-1.5">
              <Field label={copy.email}>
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
                  inputMode="email"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </Field>
              <div aria-live="polite">
                {emailFix && (
                  <p className="flex flex-wrap items-center gap-x-3 text-base text-stone-700">
                    <span>{copy.emailFix(emailFix)}</span>
                    <button
                      type="button"
                      className="inline-flex min-h-11 items-center rounded-lg px-3 font-medium text-orange-800 underline hover:bg-orange-50 focus-visible:outline-2 focus-visible:outline-orange-600"
                      onClick={() => {
                        setEmail(emailFix);
                        setEmailFix(undefined);
                      }}
                    >
                      {copy.useFix(emailFix)}
                    </button>
                  </p>
                )}
              </div>
            </div>
            <PasswordField label={copy.password} hint={copy.passwordRule} required minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </section>
          <hr className="border-stone-200" />
          <section aria-labelledby="food" className="grid gap-4">
            <div>
              <h2 id="food" className="text-lg font-semibold">{copy.foodTitle}</h2>
              <p className="text-base text-stone-700">{copy.foodHint}</p>
            </div>
            <ProfileFields value={profile} onChange={setProfile} />
          </section>
          <hr className="border-stone-200" />
          <section aria-labelledby="place" className="grid gap-4">
            <div>
              <h2 id="place" className="text-lg font-semibold">{copy.placeTitle}</h2>
              <p className="text-base text-stone-700">{copy.placeHint}</p>
            </div>
            <LocationPicker
              value={{ city: profile.city, pick: profile.pick, addressLine: profile.addressLine }}
              onChange={(patch) => setProfile((p) => ({ ...p, ...patch }))}
            />
          </section>
          <div ref={alertRef} tabIndex={-1} role="alert" className="grid gap-2 outline-none">
            {error && <ErrorNote>{error.message}</ErrorNote>}
            {error?.taken && (
              <Link className="inline-flex min-h-11 items-center font-medium text-orange-800 underline" href={loginHref(email)}>
                {copy.loginInstead}
              </Link>
            )}
            {error?.fixCity && (
              <Button
                type="button"
                variant="secondary"
                size="lg"
                onClick={() => {
                  const next: ProfileForm = { ...profile, city: error.fixCity!, pick: { source: "centre" } };
                  setProfile(next);
                  void submit(next);
                }}
              >
                {copy.centreFix(error.fixCity)}
              </Button>
            )}
          </div>
          <Button type="submit" size="lg" disabled={busy} aria-busy={busy}>
            {busy ? copy.creating : copy.create}
          </Button>
        </form>
      </Card>
    </AuthShell>
  );
}
