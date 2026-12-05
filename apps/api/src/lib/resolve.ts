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

export const RESOLVE_TIMEOUT_MESSAGE = "The link took too long to resolve, try again";

/** The overall deadline of a resolution expired (answered as 504). */
export class ResolveTimeoutError extends Error {
  constructor() {
    super(RESOLVE_TIMEOUT_MESSAGE);
  }
}

const UNREACHABLE_SPOTIFY = "Could not reach Spotify, try again";
const UNREACHABLE_ITUNES = "Could not reach iTunes, try again";
const UNREACHABLE_FEED = "Could not reach the podcast's RSS feed, try again";
const UNREADABLE_SPOTIFY = "Could not read this Spotify link";

export interface ResolveTimeouts {
  spotify: number;
  itunes: number;
  /** Per candidate feed. */
  feed: number;
}
export const DEFAULT_RESOLVE_TIMEOUTS: ResolveTimeouts = { spotify: 4000, itunes: 4000, feed: 6000 };

/** What was happening when a resolution failed; logged by the route (no secrets, no URLs). */
export interface ResolveTrace {
  stage: "spotify-embed" | "spotify-page" | "spotify-oembed" | "spotify-episode-page" | "itunes" | "feed";
  upstreamStatus: number | null;
  parsedName: string | null;
  candidateCount: number | null;
}
export const newTrace = (): ResolveTrace => ({ stage: "spotify-embed", upstreamStatus: null, parsedName: null, candidateCount: null });

export interface SpotifyDeps {
  fetch: typeof fetch;
  /** `signal` aborts the download; it is also raced, so a fetcher that ignores it cannot stall a resolution. */
  fetchFeed: (url: string, opts?: { signal?: AbortSignal }) => Promise<ParsedFeed>;
  /** Overall deadline: aborting it makes the resolution throw ResolveTimeoutError. */
  signal?: AbortSignal;
  trace?: ResolveTrace;
  timeouts?: Partial<ResolveTimeouts>;
}

export interface SpotifyResolution {
  feedUrl: string;
  feed: ParsedFeed;
  /** guid of the feed episode that matches a Spotify episode link, when found. */
  episodeGuid: string | null;
}

const HEADERS = { "user-agent": "HypeBot/0.1" };

/** Rejects as soon as `signal` aborts, even if `p` never settles. */
export function abortable<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      p.catch(() => {});
      return reject(signal.reason ?? new Error("aborted"));
    }
    const onAbort = () => reject(signal.reason ?? new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

interface Ctx {
  f: typeof fetch;
  fetchFeed: SpotifyDeps["fetchFeed"];
  deadline: AbortSignal | undefined;
  trace: ResolveTrace;
  timeouts: ResolveTimeouts;
}

function hopSignal(ctx: Ctx, ms: number): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return ctx.deadline ? AbortSignal.any([ctx.deadline, t]) : t;
}

/** GET that separates "the upstream said no such thing" (status 404/400, empty text) from "could not reach it" (SpotifyLookupError 502). */
async function getText(
  ctx: Ctx,
  url: string,
  headers: Record<string, string>,
  unreachable: string,
  ms: number,
): Promise<{ status: number; text: string }> {
  const signal = hopSignal(ctx, ms);
  try {
    const res = await abortable(ctx.f(url, { signal, headers: { ...HEADERS, ...headers } }), signal);
    ctx.trace.upstreamStatus = res.status;
    if (res.status === 404 || res.status === 400) return { status: res.status, text: "" };
    if (!res.ok) throw new SpotifyLookupError(unreachable, 502, { cause: new Error(`HTTP ${res.status}`) });
    return { status: res.status, text: await abortable(res.text(), signal) };
  } catch (cause) {
    if (ctx.deadline?.aborted) throw new ResolveTimeoutError();
    if (cause instanceof SpotifyLookupError) throw cause;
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

/**
 * Show name from open.spotify.com/embed/show/<id>. Its embedded JSON (`__NEXT_DATA__`) holds an `entity`: for a show its `name`,
 * for the latest episode (what the embed usually shows) its `subtitle` is the show name. Falls back to og:title and to
 * "<episode> - <show> | Spotify".
 */
export function parseEmbedShowName(html: string): string | null {
  const head = html.slice(0, 400_000);
  const data = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(head);
  if (data) {
    try {
      const entity = (JSON.parse(data[1]) as { props?: { pageProps?: { state?: { data?: { entity?: Record<string, unknown> } } } } }).props?.pageProps?.state?.data?.entity;
      const pick = entity?.type === "show" ? entity.name : entity?.subtitle;
      if (typeof pick === "string" && pick.trim()) return pick.trim();
    } catch {
      // fall through to the meta tags
    }
  }
  const og = metaContent(head, "og:title");
  if (og && !GENERIC_SPOTIFY_TITLE.test(og) && !/^spotify$/i.test(og)) return og;
  const t = /<title[^>]*>([^<]*)<\/title>/i.exec(head);
  const m = t && /\s-\s([^-|]+?)\s*\|\s*Spotify\s*$/i.exec(decodeEntities(t[1]));
  return m ? m[1].trim() : null;
}

/** The name as published first, then (when different) without noise like "| Podcast on Spotify" or a trailing "Podcast". */
export function showNameVariants(name: string): string[] {
  const full = name.trim();
  const stripped = full
    .replace(/\s*\|.*$/, "")
    .replace(/\s*[-–—:]?\s*\(?\bpodcast\)?\s*$/i, "")
    .trim();
  return stripped && stripped !== full ? [full, stripped] : [full];
}

/** Show name of a Spotify episode, read best-effort from the public page's og:description. */
async function episodeShowName(ctx: Ctx, id: string): Promise<string | null> {
  try {
    const { text } = await getText(ctx, `https://open.spotify.com/episode/${id}`, { "accept-language": "en" }, UNREACHABLE_SPOTIFY, ctx.timeouts.spotify);
    const desc = metaContent(text.slice(0, 300_000), "og:description");
    const show = desc && /Listen to this episode from (.+?) on Spotify/i.exec(desc);
    return show ? show[1] : null;
  } catch (err) {
    if (err instanceof ResolveTimeoutError) throw err;
    return null;
  }
}

/** Show name of a show link: embed page first, then the show page. */
async function showNameOf(ctx: Ctx, id: string): Promise<string> {
  const sources = [
    { stage: "spotify-embed" as const, url: `https://open.spotify.com/embed/show/${id}`, parse: parseEmbedShowName },
    { stage: "spotify-page" as const, url: `https://open.spotify.com/show/${id}`, parse: parseShowName },
  ];
  let unreachable = false;
  for (const src of sources) {
    ctx.trace.stage = src.stage;
    try {
      const page = await getText(ctx, src.url, { "accept-language": "en" }, UNREACHABLE_SPOTIFY, ctx.timeouts.spotify);
      const name = page.status === 200 ? src.parse(page.text) : null;
      if (name) {
        ctx.trace.parsedName = name;
        return name;
      }
    } catch (err) {
      if (!(err instanceof SpotifyLookupError)) throw err;
      unreachable = true;
    }
  }
  // An unreachable hop proves nothing about the link; only two readable pages without a name make it unreadable.
  throw unreachable ? new SpotifyLookupError(UNREACHABLE_SPOTIFY, 502) : new SpotifyLookupError(UNREADABLE_SPOTIFY);
}

interface Candidate {
  name: string;
  feedUrl: string;
  score: number;
}

async function searchItunes(ctx: Ctx, term: string): Promise<{ collectionName?: unknown; feedUrl?: unknown }[]> {
  ctx.trace.stage = "itunes";
  const res = await getText(
    ctx,
    `https://itunes.apple.com/search?media=podcast&entity=podcast&limit=10&term=${encodeURIComponent(term)}`,
    { accept: "application/json" },
    UNREACHABLE_ITUNES,
    ctx.timeouts.itunes,
  );
  if (res.status !== 200) return [];
  try {
    const data = JSON.parse(res.text) as { results?: unknown };
    return Array.isArray(data.results) ? data.results : [];
  } catch (cause) {
    throw new SpotifyLookupError(UNREACHABLE_ITUNES, 502, { cause });
  }
}

/** iTunes podcasts whose name is >= 0.6 similar to the show name (or to its normalized variant). Without a name, the top results unscored. */
async function findCandidates(ctx: Ctx, terms: string[], showName: string | null): Promise<Candidate[]> {
  const names = showName ? showNameVariants(showName) : [];
  for (const term of terms) {
    const results = await searchItunes(ctx, term);
    const candidates = results
      .flatMap((r) =>
        typeof r.collectionName === "string" && typeof r.feedUrl === "string" && /^https?:\/\//i.test(r.feedUrl)
          ? [{ name: r.collectionName, feedUrl: r.feedUrl, score: names.length ? Math.max(...names.map((n) => titleSimilarity(n, r.collectionName as string))) : 0 }]
          : [],
      )
      .filter((c) => !showName || c.score >= MIN_SHOW_SIMILARITY)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    ctx.trace.candidateCount = candidates.length;
    if (candidates.length > 0) return candidates;
  }
  return [];
}

/**
 * Fetches every candidate feed at once (each with its own timeout); the first one that `accept`s wins and the rest are aborted.
 * Also returns how many feeds failed to load.
 */
async function firstValidFeed(
  ctx: Ctx,
  candidates: Candidate[],
  accept: (feed: ParsedFeed) => { episodeGuid: string | null } | null,
): Promise<{ winner: SpotifyResolution | null; failures: number }> {
  if (candidates.length > 0) ctx.trace.stage = "feed";
  const cancel = new AbortController();
  let failures = 0;
  const attempts = candidates.map(async (c): Promise<SpotifyResolution | null> => {
    const signal = AbortSignal.any([hopSignal(ctx, ctx.timeouts.feed), cancel.signal]);
    let feed: ParsedFeed;
    try {
      feed = await abortable(ctx.fetchFeed(c.feedUrl, { signal }), signal);
    } catch {
      if (ctx.deadline?.aborted) throw new ResolveTimeoutError();
      failures++;
      return null;
    }
    const hit = accept(feed);
    return hit ? { feedUrl: c.feedUrl, feed, episodeGuid: hit.episodeGuid } : null;
  });
  try {
    const winner = await new Promise<SpotifyResolution | null>((resolve, reject) => {
      let pending = attempts.length;
      if (pending === 0) return resolve(null);
      for (const a of attempts) {
        a.then((r) => {
          if (r) resolve(r);
          else if (--pending === 0) resolve(null);
        }, reject);
      }
    });
    return { winner, failures };
  } finally {
    cancel.abort();
  }
}

/**
 * Finds the public RSS feed of a Spotify show/episode through Spotify + the iTunes Search API. Null when there is none.
 * Show names come from the embed page, then the show page (the oEmbed title of a *show* is its latest episode title);
 * oEmbed is only used for episode titles. Throws ResolveTimeoutError when `deps.signal` aborts.
 */
export async function resolveSpotify(ref: Extract<LinkRef, { kind: "spotify" }>, deps: SpotifyDeps): Promise<SpotifyResolution | null> {
  const ctx: Ctx = {
    f: deps.fetch,
    fetchFeed: deps.fetchFeed,
    deadline: deps.signal,
    trace: deps.trace ?? newTrace(),
    timeouts: { ...DEFAULT_RESOLVE_TIMEOUTS, ...deps.timeouts },
  };
  const canonical = `https://open.spotify.com/${ref.type}/${ref.id}`;

  let title = "";
  let showName: string | null;
  if (ref.type === "show") {
    showName = await showNameOf(ctx, ref.id);
    title = showName;
  } else {
    ctx.trace.stage = "spotify-oembed";
    const [res, name] = await Promise.all([
      getText(ctx, `https://open.spotify.com/oembed?url=${encodeURIComponent(canonical)}`, { accept: "application/json" }, UNREACHABLE_SPOTIFY, ctx.timeouts.spotify),
      episodeShowName(ctx, ref.id),
    ]);
    let oembed: { title?: unknown } = {};
    try {
      oembed = res.status === 200 ? (JSON.parse(res.text) as { title?: unknown }) : {};
    } catch {
      oembed = {};
    }
    if (typeof oembed.title !== "string" || !oembed.title.trim()) throw new SpotifyLookupError(UNREADABLE_SPOTIFY);
    title = oembed.title.trim();
    showName = name;
    ctx.trace.parsedName = name;
  }

  const candidates = await findCandidates(ctx, showName ? showNameVariants(showName) : [title], showName);
  const { winner, failures } = await firstValidFeed(ctx, candidates, (feed) => {
    if (ref.type === "show") return { episodeGuid: null };
    const match = bestEpisode(feed, title);
    // Without a show name the candidate is only trusted if it really contains the episode.
    if (match && (showName || match.score >= 0.8)) return { episodeGuid: match.guid };
    return showName ? { episodeGuid: null } : null;
  });
  if (winner) return winner;
  // Every matched feed failed to load: that is a fetch problem, not proof that the show is exclusive.
  if (failures > 0 && failures === candidates.length) throw new SpotifyLookupError(UNREACHABLE_FEED, 502);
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
