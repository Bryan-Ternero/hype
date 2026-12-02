import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import Parser from "rss-parser";

export class FeedError extends Error {}

export interface ParsedEpisode {
  guid: string;
  title: string;
  description: string | null;
  audioUrl: string;
  durationSec: number | null;
  publishedAt: Date | null;
}

export interface ParsedFeed {
  title: string;
  description: string | null;
  author: string | null;
  imageUrl: string | null;
  siteUrl: string | null;
  episodes: ParsedEpisode[];
}

export type FetchFeed = (url: string) => Promise<ParsedFeed>;

type Item = { guid?: string; title?: string; contentSnippet?: string; enclosure?: { url?: string }; isoDate?: string; itunes?: { duration?: string } };
const parser = new Parser<Record<string, unknown>, Item>();

/** Parses "HH:MM:SS", "MM:SS" or plain seconds into seconds. */
export function parseDuration(raw: string | undefined): number | null {
  if (!raw) return null;
  const parts = raw.trim().split(":").map(Number);
  if (parts.length === 0 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return Math.round(parts.reduce((acc, n) => acc * 60 + n, 0));
}

export async function parseFeed(xml: string): Promise<ParsedFeed> {
  let feed: Awaited<ReturnType<typeof parser.parseString>>;
  try {
    feed = await parser.parseString(xml);
  } catch {
    throw new FeedError("Could not read RSS feed");
  }
  if (!feed.title) throw new FeedError("Could not read RSS feed");
  const itunes = (feed as { itunes?: { author?: string; image?: string } }).itunes;
  const episodes: ParsedEpisode[] = [];
  for (const item of feed.items) {
    const audioUrl = item.enclosure?.url;
    if (!audioUrl) continue; // nothing to transcribe without audio
    episodes.push({
      guid: item.guid ?? audioUrl,
      title: item.title ?? "Untitled episode",
      description: item.contentSnippet ?? null,
      audioUrl,
      durationSec: parseDuration(item.itunes?.duration),
      publishedAt: item.isoDate ? new Date(item.isoDate) : null,
    });
  }
  return {
    title: feed.title,
    description: feed.description ?? null,
    author: itunes?.author ?? null,
    imageUrl: itunes?.image ?? feed.image?.url ?? null,
    siteUrl: feed.link ?? null,
    episodes,
  };
}

function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 6) {
    const a = address.toLowerCase();
    if (a.startsWith("::ffff:")) return isPrivateAddress(a.slice(7));
    return a === "::1" || a === "::" || a.startsWith("fc") || a.startsWith("fd") || a.startsWith("fe80");
  }
  const [x, y] = address.split(".").map(Number);
  return x === 10 || x === 127 || x === 0 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127);
}

const MAX_FEED_BYTES = 25 * 1024 * 1024; // large shows ship 10MB+ feeds

/** Fetches a public RSS feed with a timeout, a size cap and a basic SSRF guard. */
export async function assertPublicHttpUrl(url: URL): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FeedError("Could not read RSS feed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new FeedError("Could not read RSS feed");
  }
}

// Known limitation: DNS rebinding between lookup and fetch is not prevented (portfolio scope).
export const fetchFeed: FetchFeed = async (rawUrl) => {
  let url = new URL(rawUrl);
  let res: Response | undefined;
  // Follow redirects manually so every hop passes the SSRF guard.
  for (let hop = 0; hop <= 3; hop++) {
    await assertPublicHttpUrl(url);
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "manual", headers: { "user-agent": "HypeBot/0.1" } });
    } catch {
      throw new FeedError("Could not read RSS feed");
    }
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) break;
    url = new URL(location, url);
    res = undefined;
  }
  if (!res || !res.ok) throw new FeedError("Could not read RSS feed");
  if (Number(res.headers.get("content-length") ?? 0) > MAX_FEED_BYTES) throw new FeedError("Could not read RSS feed");
  const text = await res.text();
  if (text.length > MAX_FEED_BYTES) throw new FeedError("Could not read RSS feed");
  return parseFeed(text);
};
