"use client";
import { useEffect, useState } from "react";
import { api, type User } from "@/lib/api";

/** Current session user: undefined while loading, null when logged out. */
export function useUser() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    api<{ user: User }>("/auth/me").then((r) => setUser(r.user), () => setUser(null));
  }, []);
  return { user, setUser };
}
