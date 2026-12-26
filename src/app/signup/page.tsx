"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { api } from "@/components/api";
import { AuthShell } from "@/components/auth-shell";
import { formProblem, holdForEmailFix, isEmailTaken, loginHref } from "@/components/form-errors";
import { safeNextPath } from "@/components/group-join";
import { PasswordField } from "@/components/password-input";
import { Button, Card, ErrorNote, Field, Input } from "@/components/ui";
import { ErrorRegion, useFocusWhen } from "@/components/use-focus";
import { useLeaveIfSignedIn } from "@/components/use-me";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/core/constants";

/** Where a new account lands: the profile page in its welcome state. */
const WELCOME_PATH = "/profile?welcome=1";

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
  create: "Create account",
  creating: "Creating account…",
  opening: "Account created. Opening your profile…",
  failed: "Sign-up did not work. Check your connection and try again.",
  loginInstead: "Log in instead",
  haveAccount: "Already have an account?",
  login: "Log in",
};

export default function SignupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [emailFix, setEmailFix] = useState<string>();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<{ message: string; taken?: boolean }>();
  const [busy, setBusy] = useState(false);
  /** The account exists and the profile page is on its way. The button stays off so a second tap cannot create it twice. */
  const [opening, setOpening] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  // The hint appears after Create account is pressed, so focus follows it to its fix button.
  const fixRef = useFocusWhen<HTMLButtonElement>(emailFix);
  useLeaveIfSignedIn();

  async function submit() {
    const fix = holdForEmailFix(email, emailFix);
    if (fix) {
      setEmailFix(fix);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await api("/api/auth/signup", { method: "POST", body: { name: name || undefined, email, password } });
      // Food and place are chosen on the profile page, which opens first.
      // The form stays mounted under the next page for a moment, so it must not keep the password.
      setPassword("");
      setOpening(true);
      // `?next=` returns a new user to the page they came for, such as a group order link. Only a path on this site counts.
      router.replace(safeNextPath(new URLSearchParams(globalThis.location?.search ?? "").get("next")) ?? WELCOME_PATH);
    } catch (err) {
      setError({ message: formProblem(err, copy.failed), taken: isEmailTaken(err) });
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
          noValidate
          className="grid gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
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
                  ref={emailRef}
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setEmailFix(undefined);
                  }}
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
                      ref={fixRef}
                      type="button"
                      className="inline-flex min-h-11 items-center rounded-lg px-3 font-medium text-orange-800 underline hover:bg-orange-50 focus-visible:outline-2 focus-visible:outline-orange-600"
                      onClick={() => {
                        setEmail(emailFix);
                        setEmailFix(undefined);
                        emailRef.current?.focus();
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
          <ErrorRegion error={error}>
            {error && <ErrorNote>{error.message}</ErrorNote>}
            {error?.taken && (
              <Link className="inline-flex min-h-11 items-center font-medium text-orange-800 underline" href={loginHref(email)}>
                {copy.loginInstead}
              </Link>
            )}
          </ErrorRegion>
          <Button type="submit" size="lg" disabled={busy} aria-busy={busy}>
            {busy ? copy.creating : copy.create}
          </Button>
          <p role="status" className="text-base text-stone-800">{opening ? copy.opening : ""}</p>
        </form>
      </Card>
    </AuthShell>
  );
}
