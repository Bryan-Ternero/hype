import Link from "next/link";

export const metadata = { title: "Clip not found — Hype" };

export default function ClipNotFound() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-16 text-center">
      <h1 className="text-2xl font-bold">Clip not found</h1>
      <p className="mt-2 text-white/60">This clip does not exist or was removed.</p>
      <Link href="/" className="mt-6 inline-block text-fuchsia-400 hover:underline">
        Back to the feed
      </Link>
    </div>
  );
}
