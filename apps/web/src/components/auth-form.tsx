"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { api, API_URL, ApiError } from "@/lib/api";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const googleFailed = useSearchParams().get("error") === "google";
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
      {googleFailed && <p role="alert" className="text-sm text-red-400">Google sign-in failed. Try again or use your email and password.</p>}
      {/* Plain link: the whole OAuth flow is a chain of browser redirects handled by the API. */}
      <a href={`${API_URL}/auth/google`} className="flex items-center justify-center gap-2 rounded-lg border border-white/20 bg-white py-2 font-medium text-black hover:bg-white/90">
        <svg aria-hidden="true" viewBox="0 0 48 48" className="h-5 w-5">
          <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
          <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z" />
          <path fill="#FBBC05" d="M10.5 28.7A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.8-4.7l-7.9-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.9-6.1z" />
          <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
        </svg>
        Continue with Google
      </a>
      <p className="text-center text-xs text-white/40">or</p>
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
