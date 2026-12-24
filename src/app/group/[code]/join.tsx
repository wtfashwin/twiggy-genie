"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";

import { api } from "@/components/api";
import { AuthShell } from "@/components/auth-shell";
import { joinedLine, joinGroupOrder, nextQuery } from "@/components/group-join";
import { Button, Card, ErrorNote, MeFailed } from "@/components/ui";
import { ErrorRegion } from "@/components/use-focus";
import { useMe } from "@/components/use-me";

const LINK = "inline-flex min-h-11 items-center font-medium text-orange-800 underline";

/** Joining is a click, never a page load: a link preview or prefetch of this address cannot add anyone to a group. */
export function JoinGroup() {
  const { code } = useParams<{ code: string }>();
  const router = useRouter();
  const { me, failed, reload } = useMe({ optional: true });
  const [error, setError] = useState<string>();
  const [joined, setJoined] = useState<string>();
  const [busy, setBusy] = useState(false);
  const here = `/group/${code}`;

  if (failed) return <MeFailed onRetry={reload} />;
  if (me === null) {
    return (
      <AuthShell
        title="Join a group order"
        subtitle="Sign in to add your dishes to your friend's cart."
        footer={
          <>
            New to Twiggy?{" "}
            <Link className={LINK} href={`/signup?${nextQuery(here)}`}>
              Create an account
            </Link>
          </>
        }
      >
        <Card className="p-5 sm:p-6">
          <Link className={LINK} href={`/login?${nextQuery(here)}`}>
            Log in to join
          </Link>
        </Card>
      </AuthShell>
    );
  }
  return (
    <AuthShell
      title="Join a group order"
      subtitle="You will add dishes to one shared cart. Your own diet and allergies are checked on every dish you add. Only the host places the order."
      footer={
        <Link className={LINK} href="/profile">
          Check your diet and allergies
        </Link>
      }
    >
      <Card className="grid gap-3 p-5 sm:p-6">
        <Button
          disabled={!me || busy || joined !== undefined}
          aria-busy={busy}
          onClick={async () => {
            setBusy(true);
            setError(undefined);
            const problem = await joinGroupOrder(
              code,
              { post: (path, body) => api(path, { method: "POST", body }), leave: (path) => router.replace(path) },
              (group) => setJoined(joinedLine(group)),
            );
            setError(problem);
            setBusy(false);
          }}
        >
          {busy ? "Joining…" : "Join"}
        </Button>
        <p role="status" className="text-base text-stone-800">
          {joined ?? ""}
        </p>
        <ErrorRegion error={error}>{error && <ErrorNote>{error}</ErrorNote>}</ErrorRegion>
      </Card>
    </AuthShell>
  );
}
