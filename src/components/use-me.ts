"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import type { ProfileView } from "@/core/schemas";

import { api, ApiError } from "./api";
import { nextQuery, safeNextPath } from "./group-join";

export interface Me {
  account: { id: string; email: string | null; name: string | null; isEval: boolean };
  profile: ProfileView;
}

/** The login page for someone signed out on `here`, carrying it as `next` so login brings them back. */
export function loginPathFor(here: string): string {
  const next = safeNextPath(here);
  return next ? `/login?${nextQuery(next)}` : "/login";
}

/** The signed-in user. undefined while loading (`failed` when the call did not work, so the page can offer a retry); redirects to /login when signed out (unless optional), and back here after login. */
export function useMe(options: { optional?: boolean } = {}) {
  const router = useRouter();
  const optional = options.optional ?? false;
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api<Me>("/api/me").then(
      (value) => live && setMe(value),
      (error) => {
        if (!live) return;
        if (error instanceof ApiError && error.status === 401) {
          setMe(null);
          if (!optional) router.replace(loginPathFor(window.location.pathname + window.location.search + window.location.hash));
        } else setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [version, optional, router]);
  const reload = useCallback(() => {
    setFailed(false);
    setVersion((v) => v + 1);
  }, []);
  return { me, failed, reload };
}

/**
 * On the login and sign-up pages: someone with a live session goes straight on to the page in
 * `?next=` (or Genie) instead of filling the form again. A signed-out visitor, or a failed check, keeps the form.
 */
export function useLeaveIfSignedIn() {
  const router = useRouter();
  useEffect(() => {
    let live = true;
    api<Me>("/api/me").then(
      () => live && router.replace(safeNextPath(new URLSearchParams(window.location.search).get("next")) ?? "/chat"),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [router]);
}
