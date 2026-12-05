"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const isLogin = mode === "login";

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setError(null);
    try {
      await api(`/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
      });
      router.push("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? (err.message === "Invalid input" ? "Use a valid email and a password of 8+ characters." : err.message) : "Could not reach the server.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mx-auto mt-16 flex max-w-sm flex-col gap-4">
      <h1 className="text-2xl font-bold">{isLogin ? "Welcome back" : "Create your account"}</h1>
      <label className="flex flex-col gap-1 text-sm">
        Email
        <input name="email" type="email" required autoComplete="email" className="rounded-lg border border-white/15 bg-white/5 px-3 py-2" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Password
        <input name="password" type="password" required minLength={8} autoComplete={isLogin ? "current-password" : "new-password"} className="rounded-lg border border-white/15 bg-white/5 px-3 py-2" />
      </label>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <button disabled={pending} className="rounded-lg bg-fuchsia-600 py-2 font-medium hover:bg-fuchsia-500 disabled:opacity-50">
        {pending ? "…" : isLogin ? "Log in" : "Sign up"}
      </button>
      <p className="text-sm text-white/60">
        {isLogin ? "No account? " : "Already have an account? "}
        <Link href={isLogin ? "/register" : "/login"} className="text-fuchsia-400 hover:underline">
          {isLogin ? "Sign up" : "Log in"}
        </Link>
      </p>
    </form>
  );
}
