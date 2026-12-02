import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ClipPlayer } from "@/components/clip-player";
import { ShareButton } from "@/components/share-button";
import { formatTimestamp } from "@/lib/api";
import { fetchPublicClip } from "@/lib/server-api";

export async function generateMetadata({ params }: PageProps<"/c/[id]">): Promise<Metadata> {
  const { id } = await params;
  const data = await fetchPublicClip(id);
  if (!data) return { title: "Clip not found — Hype" };
  const { clip, podcast } = data;
  const title = `${clip.title} — ${podcast.title}`;
  const description = clip.summary;
  const url = `/c/${id}`;
  // The image comes from the colocated opengraph-image route; Next adds og:image and twitter:image.
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", title, description, url, siteName: "Hype" },
    twitter: { card: "summary_large_image", title, description },
  };
}

async function ClipView({ params }: { params: PageProps<"/c/[id]">["params"] }) {
  const { id } = await params;
  const data = await fetchPublicClip(id);
  if (!data) notFound();
  const { clip, episode, podcast } = data;
  return (
    <article className="rounded-2xl border border-white/10 bg-white/5 p-6">
      <Link href={`/podcasts/${podcast.id}`} className="flex items-center gap-2 text-sm text-white/60 hover:text-white">
        {podcast.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- remote covers from arbitrary hosts
          <img src={podcast.imageUrl} alt="" className="h-8 w-8 rounded object-cover" />
        )}
        <span>{podcast.title}</span>
        <span className="text-white/30">· {episode.title}</span>
      </Link>
      <h1 className="mt-3 text-2xl font-bold leading-tight">{clip.title}</h1>
      <p className="mt-2 text-white/70">{clip.summary}</p>
      <ClipPlayer audioUrl={clip.audioUrl} captions={clip.captions} />
      <div className="mt-4 flex items-center gap-4 text-sm">
        <ShareButton clipId={clip.id} title={clip.title} />
        <a
          href={`${episode.audioUrl}#t=${Math.floor(clip.startSec)}`}
          target="_blank"
          rel="noreferrer"
          className="ml-auto text-fuchsia-400 hover:underline"
        >
          Full episode from {formatTimestamp(clip.startSec)}
        </a>
      </div>
    </article>
  );
}

export default function Page(props: PageProps<"/c/[id]">) {
  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <Suspense fallback={<p className="text-white/50">Loading clip…</p>}>
        <ClipView params={props.params} />
      </Suspense>
    </div>
  );
}
