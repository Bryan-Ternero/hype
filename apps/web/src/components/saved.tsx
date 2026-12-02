"use client";
import Link from "next/link";
import { ClipList } from "./clip-list";
import { useUser } from "./use-user";

export function Saved() {
  const { user } = useUser();
  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <h1 className="mb-6 text-2xl font-black">Saved clips</h1>
      {user === undefined ? null : user ? (
        <ClipList path="/me/saved?limit=10" loggedIn empty="You have not saved any clips yet." />
      ) : (
        <p className="text-white/60">
          <Link href="/login" className="text-fuchsia-400 hover:underline">
            Log in
          </Link>{" "}
          to see your saved clips.
        </p>
      )}
    </div>
  );
}
