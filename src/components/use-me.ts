"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import type { ProfileView } from "@/core/schemas";

import { api, ApiError } from "./api";

export interface Me {
  account: { id: string; email: string | null; name: string | null; isEval: boolean };
  profile: ProfileView;
}

/** The signed-in user. undefined while loading (`failed` when the call did not work, so the page can offer a retry); redirects to /login when signed out (unless optional). */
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
          if (!optional) router.replace("/login");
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
