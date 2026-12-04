import type { FetchFeed, ParsedFeed } from "./rss.js";
import { isVideoId } from "./youtube.js";

export type LinkRef =
  | { kind: "rss"; url: string }
  | { kind: "spotify"; type: "show" | "episode"; id: string }
  | { kind: "youtube"; videoId: string };

export type Classification = LinkRef | { kind: "invalid"; error: string };

const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const YT_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com"]);
const INVALID_YT = "Unsupported YouTube link: paste the link of a single video (youtube.com/watch?v=, youtu.be/ or youtube.com/shorts/)";
const INVALID_SPOTIFY = "Unsupported Spotify link: paste a podcast (open.spotify.com/show/...) or episode (open.spotify.com/episode/...) link";

/** Decides what a pasted link is. Pure: never touches the network. */
export function classifyUrl(input: string): Classification {
  const raw = input.trim();
  if (raw.length === 0 || raw.length > 2048) return { kind: "invalid", error: "Invalid input" };

  if (/^spotify:/i.test(raw)) {
    const m = /^spotify:(show|episode):([A-Za-z0-9]+)$/i.exec(raw);
    if (!m || !SPOTIFY_ID.test(m[2])) return { kind: "invalid", error: INVALID_SPOTIFY };
    return { kind: "spotify", type: m[1].toLowerCase() as "show" | "episode", id: m[2] };
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: "invalid", error: "Paste a valid http(s) link" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "invalid", error: "Paste a valid http(s) link" };
  const host = url.hostname.toLowerCase();

  if (host === "open.spotify.com") {
    const m = /^\/(?:intl-[a-z]{2}(?:-[a-z]{2,4})?\/)?(show|episode)\/([^/]+)\/?$/i.exec(url.pathname);
    if (!m || !SPOTIFY_ID.test(m[2])) return { kind: "invalid", error: INVALID_SPOTIFY };
    return { kind: "spotify", type: m[1].toLowerCase() as "show" | "episode", id: m[2] };
  }

  if (host === "youtu.be") {
    const m = /^\/([^/]+)\/?$/.exec(url.pathname);
    return m && isVideoId(m[1]) ? { kind: "youtube", videoId: m[1] } : { kind: "invalid", error: INVALID_YT };
  }
  if (YT_HOSTS.has(host)) {
    if (url.pathname === "/watch") {
      const v = url.searchParams.get("v");
      return v && isVideoId(v) ? { kind: "youtube", videoId: v } : { kind: "invalid", error: INVALID_YT };
    }
    const m = /^\/shorts\/([^/]+)\/?$/.exec(url.pathname);
    return m && isVideoId(m[1]) ? { kind: "youtube", videoId: m[1] } : { kind: "invalid", error: INVALID_YT };
  }

  return { kind: "rss", url: url.toString() };
}

/** Lowercase, accent-free, punctuation-free, single-spaced. */
export function normalizeTitle(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** 0..1 similarity between two titles (token Dice, with a boost when one contains the other). */
export function titleSimilarity(a: string, b: string): number {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(na.split(" "));
  const tb = new Set(nb.split(" "));
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  const dice = (2 * common) / (ta.size + tb.size);
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  const contained = short.length >= 4 && ` ${long} `.includes(` ${short} `) ? 0.85 : 0;
  return Math.max(dice, contained);
}

export const MIN_SHOW_SIMILARITY = 0.6;
export const MIN_EPISODE_SIMILARITY = 0.6;
export const SPOTIFY_EXCLUSIVE_MESSAGE = "This Spotify podcast has no public RSS feed (Spotify exclusive), so it cannot be imported";

/** `status` 422: the link/podcast cannot be resolved; 502: an upstream (Spotify, iTunes, the feed host) could not be reached. */
export class SpotifyLookupError extends Error {
  constructor(
    message: string,
    public readonly status: 422 | 502 = 422,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

const UNREACHABLE_SPOTIFY = "Could not reach Spotify, try again";
const UNREACHABLE_ITUNES = "Could not reach iTunes, try again";
const UNREACHABLE_FEED = "Could not reach the podcast's RSS feed, try again";
const UNREADABLE_SPOTIFY = "Could not read this Spotify link";

export interface SpotifyDeps {
  fetch: typeof fetch;
  fetchFeed: FetchFeed;
}

export interface SpotifyResolution {
  feedUrl: string;
  feed: ParsedFeed;
  /** guid of the feed episode that matches a Spotify episode link, when found. */
  episodeGuid: string | null;
}

const HEADERS = { "user-agent": "HypeBot/0.1" };

/** GET that separates "the upstream said no such thing" (notFound) from "could not reach it" (SpotifyLookupError 502). */
async function getText(f: typeof fetch, url: string, headers: Record<string, string>, unreachable: string): Promise<{ status: number; text: string }> {
  let res: Response;
  try {
    res = await f(url, { signal: AbortSignal.timeout(10_000), headers: { ...HEADERS, ...headers } });
  } catch (cause) {
    throw new SpotifyLookupError(unreachable, 502, { cause });
  }
  if (res.status === 404 || res.status === 400) return { status: res.status, text: "" };
  if (!res.ok) throw new SpotifyLookupError(unreachable, 502, { cause: new Error(`HTTP ${res.status}`) });
  try {
    return { status: res.status, text: await res.text() };
  } catch (cause) {
    throw new SpotifyLookupError(unreachable, 502, { cause });
  }
}

const decodeEntities = (v: string) =>
  v
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

function metaContent(html: string, property: string): string | null {
  const m = new RegExp(`property="${property}"\\s+content="([^"]*)"`, "i").exec(html) ?? new RegExp(`content="([^"]*)"\\s+property="${property}"`, "i").exec(html);
  return m ? decodeEntities(m[1]).trim() : null;
}

const GENERIC_SPOTIFY_TITLE = /^spotify\b.*(web player|listen to)/i;

/** Show name from a Spotify show page: og:title ("NPR News Now"), else <title> ("NPR News Now | Listen to the Podcast on Spotify"). */
export function parseShowName(html: string): string | null {
  const head = html.slice(0, 300_000);
  const og = metaContent(head, "og:title");
  if (og && !GENERIC_SPOTIFY_TITLE.test(og)) return og;
  const t = /<title>([^<]*)<\/title>/i.exec(head);
  if (!t) return null;
  const name = decodeEntities(t[1]).replace(/\s*\|\s*(?:Listen to the )?Podcast on Spotify\s*$/i, "").trim();
  return name && !GENERIC_SPOTIFY_TITLE.test(name) && !/page not found/i.test(name) ? name : null;
}

/** Show name of a Spotify episode, read best-effort from the public page's og:description. */
async function episodeShowName(f: typeof fetch, id: string): Promise<string | null> {
  try {
    const { text } = await getText(f, `https://open.spotify.com/episode/${id}`, { "accept-language": "en" }, UNREACHABLE_SPOTIFY);
    const desc = metaContent(text.slice(0, 300_000), "og:description");
    const show = desc && /Listen to this episode from (.+?) on Spotify/i.exec(desc);
    return show ? show[1] : null;
  } catch {
    return null;
  }
}

/**
 * Finds the public RSS feed of a Spotify show/episode through Spotify + the iTunes Search API. Null when there is none.
 * Note: the oEmbed title of a *show* is its latest episode title, so the show name comes from the show page.
 */
export async function resolveSpotify(ref: Extract<LinkRef, { kind: "spotify" }>, deps: SpotifyDeps): Promise<SpotifyResolution | null> {
  const canonical = `https://open.spotify.com/${ref.type}/${ref.id}`;
  let title: string;
  let showName: string | null;
  if (ref.type === "show") {
    const page = await getText(deps.fetch, canonical, { "accept-language": "en" }, UNREACHABLE_SPOTIFY);
    showName = page.status === 200 ? parseShowName(page.text) : null;
    if (!showName) throw new SpotifyLookupError(UNREADABLE_SPOTIFY);
    title = showName;
  } else {
    const res = await getText(deps.fetch, `https://open.spotify.com/oembed?url=${encodeURIComponent(canonical)}`, { accept: "application/json" }, UNREACHABLE_SPOTIFY);
    let oembed: { title?: unknown } = {};
    try {
      oembed = res.status === 200 ? (JSON.parse(res.text) as { title?: unknown }) : {};
    } catch {
      oembed = {};
    }
    if (typeof oembed.title !== "string" || !oembed.title.trim()) throw new SpotifyLookupError(UNREADABLE_SPOTIFY);
    title = oembed.title.trim();
    showName = await episodeShowName(deps.fetch, ref.id);
  }

  const term = showName ?? title;
  let results: { collectionName?: unknown; feedUrl?: unknown }[] = [];
  const itunes = await getText(
    deps.fetch,
    `https://itunes.apple.com/search?media=podcast&entity=podcast&limit=10&term=${encodeURIComponent(term)}`,
    { accept: "application/json" },
    UNREACHABLE_ITUNES,
  );
  if (itunes.status === 200) {
    try {
      const data = JSON.parse(itunes.text) as { results?: unknown };
      if (Array.isArray(data.results)) results = data.results;
    } catch (cause) {
      throw new SpotifyLookupError(UNREACHABLE_ITUNES, 502, { cause });
    }
  }

  const candidates = results
    .flatMap((r) =>
      typeof r.collectionName === "string" && typeof r.feedUrl === "string" && /^https?:\/\//i.test(r.feedUrl)
        ? [{ name: r.collectionName, feedUrl: r.feedUrl, score: showName ? titleSimilarity(showName, r.collectionName) : 0 }]
        : [],
    )
    .filter((c) => !showName || c.score >= MIN_SHOW_SIMILARITY)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  let feedFailures = 0;
  for (const c of candidates) {
    let feed: ParsedFeed;
    try {
      feed = await deps.fetchFeed(c.feedUrl);
    } catch {
      feedFailures++;
      continue;
    }
    if (ref.type === "show") return { feedUrl: c.feedUrl, feed, episodeGuid: null };
    const match = bestEpisode(feed, title);
    // Without a show name the candidate is only trusted if it really contains the episode.
    if (match && (showName || match.score >= 0.8)) return { feedUrl: c.feedUrl, feed, episodeGuid: match.guid };
    if (showName) return { feedUrl: c.feedUrl, feed, episodeGuid: null };
  }
  // Every matched feed failed to load: that is a fetch problem, not proof that the show is exclusive.
  if (feedFailures > 0 && feedFailures === candidates.length) throw new SpotifyLookupError(UNREACHABLE_FEED, 502);
  return null;
}

function bestEpisode(feed: ParsedFeed, title: string): { guid: string; score: number } | null {
  let best: { guid: string; score: number } | null = null;
  for (const e of feed.episodes) {
    const score = titleSimilarity(title, e.title);
    if (score >= MIN_EPISODE_SIMILARITY && (!best || score > best.score)) best = { guid: e.guid, score };
  }
  return best;
}
