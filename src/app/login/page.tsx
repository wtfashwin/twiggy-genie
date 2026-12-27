"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { FALLBACK_ERRORS } from "@/components/form-errors";
import { api } from "@/components/api";
import { AuthShell } from "@/components/auth-shell";
import { nextQuery, safeNextPath } from "@/components/group-join";
import { PasswordField } from "@/components/password-input";
import { Button, Card, ErrorNote, Field, Input } from "@/components/ui";
import { ErrorRegion } from "@/components/use-focus";
import { useLeaveIfSignedIn } from "@/components/use-me";

export default function LoginPage() {
  // useSearchParams needs a Suspense boundary so the page can still be built ahead of time.
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}

/** `?email=` fills the field, so "Log in instead" on sign-up does not make the user type it again. */
function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState(params.get("email") ?? "");
  /** `?next=` returns the user to the page they came for, such as a group order link. Only a path on this site counts. */
  const next = safeNextPath(params.get("next"));
  useLeaveIfSignedIn();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  return (
    <AuthShell
      title="Log in"
      subtitle="Order food by chat with Genie."
      footer={
        <>
          New to Twiggy?{" "}
          <Link className="font-medium text-orange-700 hover:underline" href={next ? `/signup?${nextQuery(next)}` : "/signup"}>
            Create an account
          </Link>
        </>
      }
    >
      <Card className="p-5 sm:p-6">
        <form
          noValidate
          className="grid gap-3.5"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(undefined);
            try {
              await api("/api/auth/login", { method: "POST", body: { email, password } });
              setPassword("");
              router.replace(next ?? "/chat");
            } catch (err) {
              setError(err instanceof Error ? err.message : FALLBACK_ERRORS.login);
              setBusy(false);
            }
          }}
        >
          <Field label="Email">
            <Input autoFocus className="w-full" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false} />
          </Field>
          <PasswordField label="Password" required maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          {/* Reserved slot so the card does not jump when the error appears. */}
          <div className="min-h-10">
            {error && (
              <ErrorRegion error={error}>
                <ErrorNote>{error}</ErrorNote>
              </ErrorRegion>
            )}
          </div>
          <Button type="submit" disabled={busy} aria-busy={busy} className="w-full">
            {busy ? "Logging in…" : "Log in"}
          </Button>
        </form>
      </Card>
    </AuthShell>
  );
}
