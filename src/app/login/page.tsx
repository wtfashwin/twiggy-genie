"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/components/api";
import { AuthShell } from "@/components/auth-shell";
import { Button, Card, ErrorNote, Field, Input } from "@/components/ui";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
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
          <Link className="font-medium text-orange-700 hover:underline" href="/signup">
            Create an account
          </Link>
        </>
      }
    >
      <Card className="max-w-md p-6">
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(undefined);
            try {
              await api("/api/auth/login", { method: "POST", body: { email, password } });
              router.replace("/chat");
            } catch (err) {
              setError(err instanceof Error ? err.message : "Login failed");
              setBusy(false);
            }
          }}
        >
          <Field label="Email">
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </Field>
          <Field label="Password">
            <Input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </Field>
          {error && <ErrorNote>{error}</ErrorNote>}
          <Button type="submit" disabled={busy}>
            {busy ? "Logging in…" : "Log in"}
          </Button>
        </form>
      </Card>
    </AuthShell>
  );
}
