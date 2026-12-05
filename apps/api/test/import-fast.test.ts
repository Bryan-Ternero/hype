import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEmbedShowName, showNameVariants } from "../src/lib/resolve.js";
import { parseFeed } from "../src/lib/rss.js";
import { feedXml, registerUser, setup } from "./helpers.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const EMBED = fixture("spotify-embed-show.html");
const SHOW_PAGE = fixture("spotify-show-page.html");
const ITUNES = fixture("itunes-npr-news-now.json");
const NPR_SHOW = "6BRSvIBNQnB68GuoXJRCnQ";
const NPR_FEED = "https://feeds.npr.org/500005/podcast.xml";
const SLOW = "Could not reach Spotify, try again";

type Ctx = Awaited<ReturnType<typeof setup>>;
let ctx: Ctx | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await ctx?.app.close();
  await ctx?.client.close();
  ctx = undefined;
});

const ok = (body: string) => new Response(body, { status: 200 });
const never = () => new Promise<Response>(() => {});
const itunesFor = (...feeds: [string, string][]) =>
  JSON.stringify({ resultCount: feeds.length, results: feeds.map(([collectionName, feedUrl]) => ({ collectionName, feedUrl })) });

interface Handlers {
  embed?: () => Response | Promise<Response>;
  page?: () => Response | Promise<Response>;
  itunes?: (term: string) => Response | Promise<Response>;
}
function web(h: Handlers = {}) {
  const requests: string[] = [];
  const f = (async (input: string | URL) => {
    const url = String(input);
    requests.push(url);
    if (url.startsWith("https://open.spotify.com/embed/show/")) return (h.embed ?? (() => ok(EMBED)))();
    if (url.startsWith("https://open.spotify.com/show/")) return (h.page ?? (() => ok(SHOW_PAGE)))();
    if (url.startsWith("https://itunes.apple.com/search")) return (h.itunes ?? (() => ok(ITUNES)))(new URL(url).searchParams.get("term") ?? "");
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  return { requests, fetch: f };
}
const nprFeed = async (url: string) => {
  if (url === NPR_FEED) return parseFeed(feedXml);
  throw new Error("unexpected feed " + url);
};
const post = (c: Ctx, cookie: string, url: string) => c.app.inject({ method: "POST", url: "/import", headers: { cookie }, payload: { url } });
const SHOW_URL = `https://open.spotify.com/show/${NPR_SHOW}`;
const count = async (c: Ctx, t: string) => (await c.client.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0].n;

describe("parseEmbedShowName", () => {
  it("reads the show name from the embedded JSON of an episode entity (subtitle)", () => {
    expect(parseEmbedShowName(EMBED)).toBe("NPR News Now");
  });
  it("reads entity.name when the entity is a show", () => {
    const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: { type: "show", name: "Algo Pasa" } } } } } })}</script>`;
    expect(parseEmbedShowName(html)).toBe("Algo Pasa");
  });
  it("falls back to og:title, then to the '<episode> - <show> | Spotify' title", () => {
    expect(parseEmbedShowName(`<meta property="og:title" content="Q&amp;A Show"/>`)).toBe("Q&A Show");
    expect(parseEmbedShowName("<title>Some episode - NPR News Now | Spotify</title>")).toBe("NPR News Now");
  });
  it("returns null for generic or empty pages and broken JSON", () => {
    expect(parseEmbedShowName("<html></html>")).toBeNull();
    expect(parseEmbedShowName(`<title>Spotify</title><script id="__NEXT_DATA__" type="application/json">{oops</script>`)).toBeNull();
  });
});

describe("showNameVariants (name normalization)", () => {
  it("strips Spotify and 'Podcast' suffixes and keeps the original first", () => {
    expect(showNameVariants("NPR News Now")).toEqual(["NPR News Now"]);
    expect(showNameVariants("Algo | Podcast on Spotify")).toEqual(["Algo | Podcast on Spotify", "Algo"]);
    expect(showNameVariants("The Daily Podcast")).toEqual(["The Daily Podcast", "The Daily"]);
    expect(showNameVariants("Hard Fork - Podcast")).toEqual(["Hard Fork - Podcast", "Hard Fork"]);
    expect(showNameVariants("Radio (Podcast)")).toEqual(["Radio (Podcast)", "Radio"]);
  });
  it("never strips a name down to nothing", () => {
    expect(showNameVariants("Podcast")).toEqual(["Podcast"]);
  });
});

describe("POST /import for Spotify shows: sources and normalization", () => {
  it("uses the embed page first and does not touch the show page when it has the name", async () => {
    const w = web();
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ kind: "spotify", podcast: { feedUrl: NPR_FEED } });
    expect(w.requests[0]).toBe(`https://open.spotify.com/embed/show/${NPR_SHOW}`);
    expect(w.requests.some((r) => r.startsWith("https://open.spotify.com/show/"))).toBe(false);
  });

  it("falls back to the show page when the embed page has no usable name", async () => {
    const w = web({ embed: () => new Response("nope", { status: 404 }) });
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(201);
    expect(w.requests.slice(0, 2)).toEqual([`https://open.spotify.com/embed/show/${NPR_SHOW}`, SHOW_URL]);
  });

  it("retries iTunes with the name without 'Podcast' suffixes when the full name finds nothing", async () => {
    const terms: string[] = [];
    const w = web({
      embed: () => ok(`<meta property="og:title" content="NPR News Now Podcast"/>`),
      itunes: (term) => {
        terms.push(term);
        return ok(term === "NPR News Now" ? ITUNES : JSON.stringify({ resultCount: 0, results: [] }));
      },
    });
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(201);
    expect(terms).toEqual(["NPR News Now Podcast", "NPR News Now"]);
  });

  it("accepts a match through the normalized name even when the raw name scores below 0.6", async () => {
    const w = web({
      embed: () => ok(`<meta property="og:title" content="Totally Different Words Podcast | Podcast on Spotify"/>`),
      itunes: () => ok(itunesFor(["Totally Different Words", "https://example.com/x.xml"])),
    });
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: async () => parseFeed(feedXml) });
    const { cookie } = await registerUser(ctx.app);
    expect((await post(ctx, cookie, SHOW_URL)).statusCode).toBe(201);
  });
});

describe("POST /import for Spotify shows: cache", () => {
  it("a repeat paste of a known show answers from the database with zero network calls", async () => {
    const w = web();
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed });
    const { cookie } = await registerUser(ctx.app);
    const first = await post(ctx, cookie, SHOW_URL);
    expect(first.statusCode).toBe(201);
    const stored = await ctx.client.query<{ spotify_id: string }>("select spotify_id from podcasts");
    expect(stored.rows).toEqual([{ spotify_id: NPR_SHOW }]);

    const httpBefore = w.requests.length;
    const feedsBefore = ctx.fetched.length;
    const throwing = vi.fn(async () => {
      throw new Error("no network expected");
    });
    ctx.app.httpFetch = throwing as unknown as typeof fetch;
    ctx.app.fetchFeed = throwing as never;
    const again = await post(ctx, cookie, `https://open.spotify.com/intl-es/show/${NPR_SHOW}`);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ kind: "spotify", podcast: { id: first.json().podcast.id, feedUrl: NPR_FEED } });
    expect(again.json().episodesImported).toBe(first.json().episodesImported);
    expect(throwing).not.toHaveBeenCalled();
    expect(w.requests.length).toBe(httpBefore);
    expect(ctx.fetched.length).toBe(feedsBefore);
    expect(await count(ctx, "podcasts")).toBe(1);
  });
});

describe("POST /import: deadline and per-hop timeouts", () => {
  it("answers 504 quickly when the whole resolution exceeds the deadline, storing nothing", async () => {
    const w = web({ embed: never, page: never });
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed, importDeadlineMs: 60 });
    const { cookie } = await registerUser(ctx.app);
    const t0 = Date.now();
    const res = await post(ctx, cookie, SHOW_URL);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(res.statusCode).toBe(504);
    expect(res.json()).toEqual({ error: "The link took too long to resolve, try again" });
    expect(await count(ctx, "podcasts")).toBe(0);
  });

  it("applies the deadline to hanging RSS feeds too", async () => {
    ctx = await setup({ fetchFeed: () => new Promise(() => {}), importDeadlineMs: 60 });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, "https://slow.example.com/feed.xml");
    expect(res.statusCode).toBe(504);
    expect(res.json()).toEqual({ error: "The link took too long to resolve, try again" });
  });

  it("a hanging Spotify hop fails by its own timeout (502) before the overall deadline", async () => {
    const w = web({ embed: never, page: never });
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed, importDeadlineMs: 5000, resolveTimeouts: { spotify: 30 } });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: SLOW });
  });

  it("a hanging iTunes hop fails with 502 'Could not reach iTunes'", async () => {
    const w = web({ itunes: never });
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed, importDeadlineMs: 5000, resolveTimeouts: { itunes: 30 } });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "Could not reach iTunes, try again" });
  });

  it("a feed that exceeds its per-candidate timeout counts as unreachable (502)", async () => {
    const w = web();
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: () => new Promise(() => {}), importDeadlineMs: 5000, resolveTimeouts: { feed: 30 } });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "Could not reach the podcast's RSS feed, try again" });
  });
});

describe("POST /import: candidate feeds are fetched in parallel", () => {
  it("starts every candidate at once and the first valid feed wins without waiting for slow ones", async () => {
    const started: string[] = [];
    const urls = ["https://a.example/a.xml", "https://b.example/b.xml", "https://c.example/c.xml"];
    const w = web({ itunes: () => ok(itunesFor(["NPR News Now", urls[0]], ["NPR News Now", urls[1]], ["NPR News Now", urls[2]])) });
    ctx = await setup({
      httpFetch: w.fetch,
      importDeadlineMs: 5000,
      fetchFeed: async (url) => {
        started.push(url);
        if (url === urls[1]) return parseFeed(feedXml);
        return new Promise(() => {});
      },
    });
    const { cookie } = await registerUser(ctx.app);
    const t0 = Date.now();
    const res = await post(ctx, cookie, SHOW_URL);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(res.statusCode).toBe(201);
    expect(res.json().podcast.feedUrl).toBe(urls[1]);
    expect([...started].sort()).toEqual([...urls].sort());
  });

  it("falls through failed candidates to a later valid one", async () => {
    const urls = ["https://a.example/a.xml", "https://b.example/b.xml"];
    const w = web({ itunes: () => ok(itunesFor(["NPR News Now", urls[0]], ["NPR News Now", urls[1]])) });
    ctx = await setup({
      httpFetch: w.fetch,
      fetchFeed: async (url) => {
        if (url === urls[1]) return parseFeed(feedXml);
        throw new Error("broken");
      },
    });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(201);
    expect(res.json().podcast.feedUrl).toBe(urls[1]);
  });
});

describe("POST /import: structured failure log", () => {
  const warned = (c: Ctx) => vi.spyOn(c.app.log, "warn");

  it("logs stage, upstream status, parsed name, candidate count and elapsed ms for an exclusive", async () => {
    const w = web({ itunes: () => ok(JSON.stringify({ resultCount: 0, results: [] })) });
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed });
    const { cookie } = await registerUser(ctx.app);
    const spy = warned(ctx);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(422);
    const call = spy.mock.calls.find((c) => c[1] === "import resolve failed");
    expect(call).toBeTruthy();
    expect(call![0]).toMatchObject({ kind: "spotify", stage: "itunes", upstreamStatus: 200, parsedName: "NPR News Now", candidateCount: 0, status: 422 });
    expect(typeof (call![0] as { elapsedMs: number }).elapsedMs).toBe("number");
    expect(JSON.stringify(call![0])).not.toMatch(/cookie|secret|password|token/i);
  });

  it("logs the failing stage and upstream status of an unreachable upstream", async () => {
    const w = web({ embed: () => new Response("x", { status: 503 }), page: () => new Response("x", { status: 503 }) });
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed });
    const { cookie } = await registerUser(ctx.app);
    const spy = warned(ctx);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(502);
    const call = spy.mock.calls.find((c) => c[1] === "import resolve failed");
    expect(call![0]).toMatchObject({ stage: "spotify-page", upstreamStatus: 503, parsedName: null, status: 502 });
  });

  it("logs deadline failures with status 504", async () => {
    const w = web({ embed: never, page: never });
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed, importDeadlineMs: 40 });
    const { cookie } = await registerUser(ctx.app);
    const spy = warned(ctx);
    const res = await post(ctx, cookie, SHOW_URL);
    expect(res.statusCode).toBe(504);
    const call = spy.mock.calls.find((c) => c[1] === "import resolve failed");
    expect(call![0]).toMatchObject({ status: 504, stage: "spotify-embed" });
  });
});
