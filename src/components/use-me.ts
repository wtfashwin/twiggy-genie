"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import type { ProfileView } from "@/core/schemas";

import { api, ApiError } from "./api";

export interface Me {
  account: { id: string; email: string | null; name: string | null; isEval: boolean };
  profile: ProfileView;
  localities: Record<string, { id: string; label: string }[]>;
}

/** The signed-in user. undefined while loading; redirects to /login when signed out (unless optional). */
export function useMe(options: { optional?: boolean } = {}) {
  const router = useRouter();
  const optional = options.optional ?? false;
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    api<Me>("/api/me").then(
      (value) => live && setMe(value),
      (error) => {
        if (!live) return;
        if (error instanceof ApiError && error.status === 401) {
          setMe(null);
          if (!optional) router.replace("/login");
        } else console.error(error);
      },
    );
    return () => {
      live = false;
    };
  }, [version, optional, router]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { me, reload };
}
