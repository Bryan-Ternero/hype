import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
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

/** `signal` (optional) aborts the download, e.g. when an import deadline expires. */
export type FetchFeed = (url: string, opts?: { signal?: AbortSignal }) => Promise<ParsedFeed>;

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
    imageUrl: httpUrlOrNull(itunes?.image ?? feed.image?.url),
    siteUrl: httpUrlOrNull(feed.link),
    episodes,
  };
}

// Special-purpose ranges (IANA) that must never be fetched on behalf of users.
const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001:db8::", 32],
  ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blocked.addSubnet(net, prefix, "ipv6");

/** Converts an IPv4-mapped IPv6 address (dotted or hex form) to IPv4, else null. */
function mappedIPv4(address: string): string | null {
  // WHATWG URL canonicalizes any spelling (dotted, hex, expanded zeros) to "[::ffff:hhhh:hhhh]".
  const canonical = new URL(`http://[${address}]/`).hostname;
  const hex = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/i.exec(canonical);
  if (!hex) return null;
  const [hi, lo] = [Number.parseInt(hex[1], 16), Number.parseInt(hex[2], 16)];
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  if (family !== 6) return true; // not an IP: refuse
  const v4 = mappedIPv4(address);
  if (v4) return blocked.check(v4, "ipv4");
  return blocked.check(address, "ipv6");
}

/** Keeps only http(s) links from feed metadata (no javascript:, data:, ...). */
function httpUrlOrNull(value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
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
export const fetchFeed: FetchFeed = async (rawUrl, opts) => {
  const signal = () => (opts?.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000));
  let url = new URL(rawUrl);
  let res: Response | undefined;
  // Follow redirects manually so every hop passes the SSRF guard.
  for (let hop = 0; hop <= 3; hop++) {
    await assertPublicHttpUrl(url);
    try {
      res = await fetch(url, { signal: signal(), redirect: "manual", headers: { "user-agent": "HypeBot/0.1" } });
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
