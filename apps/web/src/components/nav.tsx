"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { useUser } from "./use-user";

export function Nav() {
  const { user, setUser } = useUser();
  const router = useRouter();
  async function logout() {
    await api("/auth/logout", { method: "POST" });
    setUser(null);
    router.push("/");
  }
  return (
    <header className="border-b border-white/10">
      <nav className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="flex items-center gap-5 text-sm">
          <Link href="/" className="text-xl font-black tracking-tight">
            hype<span className="text-fuchsia-500">.</span>
          </Link>
          <Link href="/search" className="hover:text-fuchsia-400">Search</Link>
          <Link href="/podcasts" className="hover:text-fuchsia-400">Podcasts</Link>
          <Link href="/import" className="hover:text-fuchsia-400">Import</Link>
          {user && <Link href="/saved" className="hover:text-fuchsia-400">Saved</Link>}
        </div>
        <div className="flex items-center gap-4 text-sm">
          {user === undefined ? null : user ? (
            <>
              {user.avatarUrl && (
                // eslint-disable-next-line @next/next/no-img-element -- remote Google avatar, tiny
                <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" className="h-6 w-6 rounded-full" />
              )}
              <span className="text-white/60">{user.name ?? user.email}</span>
              <button onClick={logout} className="hover:text-fuchsia-400">Log out</button>
            </>
          ) : (
            <>
              <Link href="/login" className="hover:text-fuchsia-400">Log in</Link>
              <Link href="/register" className="rounded-full bg-fuchsia-600 px-3 py-1.5 font-medium hover:bg-fuchsia-500">Sign up</Link>
            </>
          )}
        </div>
      </nav>
    </header>
  );
}
