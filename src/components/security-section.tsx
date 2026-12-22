"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/core/constants";

import { api, ApiError } from "./api";
import { PasswordField } from "./password-input";
import { Button, Card, ErrorNote } from "./ui";
import { ErrorRegion, useFocusWhen, useRefocusOnClose } from "./use-focus";

/** The code the server answers when the current password is wrong. */
const WRONG_PASSWORD_CODE = "WRONG_PASSWORD";

const copy = {
  title: "Security",
  changeTitle: "Change password",
  current: "Current password",
  next: "New password",
  rule: `Use ${PASSWORD_MIN_LENGTH} or more characters.`,
  change: "Change password",
  changing: "Changing…",
  done: "Password changed. Other devices were signed out.",
  failed: "The password was not changed. Check your connection and try again.",
  logoutTitle: "Log out of all devices",
  logoutHint: "Use this if you lost a phone or used a shared computer.",
  logoutAsk: "Log out of all devices",
  confirmText: "This logs you out everywhere, including here. API tokens stay active, so your connected AI assistants keep working.",
  manage: "Manage API tokens",
  confirmYes: "Yes, log out everywhere",
  confirming: "Logging out…",
  cancel: "Cancel",
  logoutFailed: "We could not log you out everywhere. Check your connection and try again.",
};

export type PasswordState = { kind: "idle" } | { kind: "busy" } | { kind: "done" } | { kind: "error"; message: string; field: "current" | "new" };

/** Typing again makes an old result untrue: a finished message and an error both go. */
export function afterPasswordEdit(s: PasswordState): PasswordState {
  return s.kind === "done" || s.kind === "error" ? { kind: "idle" } : s;
}

export function PasswordChangeView({ state, onSubmit, onEdit }: { state: PasswordState; onSubmit: (current: string, next: string) => Promise<boolean> | void; /** Called when the person types again, so a finished message can go. */ onEdit?: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const kind = state.kind;
  const field = state.kind === "error" ? state.field : undefined;
  useEffect(() => {
    if (kind === "error") (field === "current" ? currentRef : nextRef).current?.focus();
  }, [kind, field]);
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void Promise.resolve(onSubmit(current, next)).then((ok) => {
          if (ok) {
            setCurrent("");
            setNext("");
          }
        });
      }}
    >
      <h3 className="text-lg font-semibold">{copy.changeTitle}</h3>
      <PasswordField ref={currentRef} label={copy.current} required maxLength={PASSWORD_MAX_LENGTH} value={current} onChange={(e) => {
        setCurrent(e.target.value);
        onEdit?.();
      }} autoComplete="current-password" />
      <PasswordField ref={nextRef} label={copy.next} hint={copy.rule} required minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} value={next} onChange={(e) => {
        setNext(e.target.value);
        onEdit?.();
      }} autoComplete="new-password" />
      <div role="alert">{state.kind === "error" && <ErrorNote>{state.message}</ErrorNote>}</div>
      <p aria-live="polite" className="text-base text-emerald-800">{state.kind === "done" ? copy.done : ""}</p>
      <Button type="submit" size="lg" className="justify-self-start" disabled={state.kind === "busy"} aria-busy={state.kind === "busy"}>
        {state.kind === "busy" ? copy.changing : copy.change}
      </Button>
    </form>
  );
}

export function LogoutAllView({ confirming, busy, error, onAsk, onCancel, onConfirm }: { confirming: boolean; busy: boolean; error?: string; onAsk: () => void; onCancel: () => void; onConfirm: () => void }) {
  const groupRef = useFocusWhen<HTMLDivElement>(confirming);
  const askRef = useRefocusOnClose<HTMLButtonElement>(confirming);
  return (
    <div className="grid gap-3">
      <h3 className="text-lg font-semibold">{copy.logoutTitle}</h3>
      <p className="text-base text-stone-700">{copy.logoutHint}</p>
      {confirming ? (
        <div ref={groupRef} tabIndex={-1} role="group" aria-label={copy.logoutTitle} className="grid gap-3 rounded-xl border border-stone-300 bg-stone-50 p-4 outline-none">
          <p className="text-base text-stone-900">{copy.confirmText}</p>
          <Link href="/connect" className="inline-flex min-h-11 items-center font-medium text-orange-800 underline">{copy.manage}</Link>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="danger" size="lg" disabled={busy} aria-busy={busy} onClick={onConfirm}>{busy ? copy.confirming : copy.confirmYes}</Button>
            <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={onCancel}>{copy.cancel}</Button>
          </div>
        </div>
      ) : (
        <Button ref={askRef} type="button" variant="danger" size="lg" className="justify-self-start" onClick={onAsk}>{copy.logoutAsk}</Button>
      )}
      <ErrorRegion error={error}>{error && <ErrorNote>{error}</ErrorNote>}</ErrorRegion>
    </div>
  );
}

export function SecuritySection() {
  const router = useRouter();
  const [password, setPassword] = useState<PasswordState>({ kind: "idle" });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logoutError, setLogoutError] = useState<string>();
  return (
    <section aria-labelledby="security" className="mt-8">
      <h2 id="security" className="mb-3 text-xl font-semibold tracking-tight">{copy.title}</h2>
      <Card className="grid gap-8 p-5 sm:p-6">
        <PasswordChangeView
          state={password}
          onEdit={() => setPassword(afterPasswordEdit)}
          onSubmit={async (current_password, new_password) => {
            setPassword({ kind: "busy" });
            try {
              await api("/api/auth/password", { method: "POST", body: { current_password, new_password } });
              setPassword({ kind: "done" });
              return true;
            } catch (error) {
              const message = error instanceof Error ? error.message : copy.failed;
              setPassword({ kind: "error", message, field: error instanceof ApiError && error.code === WRONG_PASSWORD_CODE ? "current" : "new" });
              return false;
            }
          }}
        />
        <hr className="border-stone-200" />
        <LogoutAllView
          confirming={confirming}
          busy={busy}
          error={logoutError}
          onAsk={() => setConfirming(true)}
          onCancel={() => setConfirming(false)}
          onConfirm={async () => {
            setBusy(true);
            setLogoutError(undefined);
            try {
              await api("/api/auth/logout-all", { method: "POST" });
              router.replace("/login");
            } catch (error) {
              setLogoutError(error instanceof Error ? error.message : copy.logoutFailed);
              setBusy(false);
            }
          }}
        />
      </Card>
    </section>
  );
}
