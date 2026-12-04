import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { classifyUrl, parseShowName, resolveSpotify } from "../src/lib/resolve.js";
import { parseFeed } from "../src/lib/rss.js";
import { fetchYouTubeVideo, YtDlpError, type YtDlpRunner } from "../src/lib/youtube.js";
import { feedXml, registerUser, setup } from "./helpers.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const OEMBED = fixture("spotify-show-oembed.json");
const SHOW_PAGE = fixture("spotify-show-page.html");
const ITUNES = fixture("itunes-npr-news-now.json");
const NPR_SHOW = "6BRSvIBNQnB68GuoXJRCnQ";
const NPR_FEED = "https://feeds.npr.org/500005/podcast.xml";
const VID = "jNQXAC9IVRw";

type Ctx = Awaited<ReturnType<typeof setup>>;
let ctx: Ctx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  await ctx?.client.close();
  ctx = undefined;
});

const ok = (body: string) => new Response(body, { status: 200 });
interface Web {
  requests: { url: string; headers: Record<string, string> }[];
  fetch: typeof fetch;
}
function web(handlers: { page?: () => Response; oembed?: () => Response; itunes?: () => Response }): Web {
  const requests: Web["requests"] = [];
  return {
    requests,
    fetch: (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      if (url.startsWith("https://open.spotify.com/oembed")) return (handlers.oembed ?? (() => ok(OEMBED)))();
      if (url.startsWith("https://open.spotify.com/show/")) return (handlers.page ?? (() => ok(SHOW_PAGE)))();
      if (url.startsWith("https://itunes.apple.com/search")) return (handlers.itunes ?? (() => ok(ITUNES)))();
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch,
  };
}
const nprFeed = async (url: string) => {
  if (url === NPR_FEED) return parseFeed(feedXml);
  throw new Error("unexpected feed " + url);
};
const post = (c: Ctx, cookie: string, url: string) => c.app.inject({ method: "POST", url: "/import", headers: { cookie }, payload: { url } });
const count = async (c: Ctx, t: string) => (await c.client.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0].n;

describe("parseShowName", () => {
  it("prefers og:title of the show page (the real NPR News Now page)", () => {
    expect(parseShowName(SHOW_PAGE)).toBe("NPR News Now");
  });
  it("accepts the reversed attribute order and decodes entities", () => {
    expect(parseShowName(`<meta content="Q&amp;A &#x27;Show&#x27;" property="og:title"/>`)).toBe("Q&A 'Show'");
  });
  it("falls back to <title> without the Spotify suffix", () => {
    expect(parseShowName("<title>NPR News Now | Listen to the Podcast on Spotify</title>")).toBe("NPR News Now");
    expect(parseShowName("<title>Algo | Podcast on Spotify</title>")).toBe("Algo");
  });
  it("ignores the generic web-player page and empty html", () => {
    expect(parseShowName(`<title>Page not found</title><meta property="og:title" content="Spotify - Web Player: Listen to Music, Podcasts, and Audiobooks Online"/>`)).toBeNull();
    expect(parseShowName("<html></html>")).toBeNull();
  });
});

describe("Spotify show whose oEmbed returns an episode title", () => {
  it("imports NPR News Now through the show page name and the iTunes match", async () => {
    const w = web({});
    ctx = await setup({ httpFetch: w.fetch, fetchFeed: nprFeed });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, `https://open.spotify.com/show/${NPR_SHOW}`);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ kind: "spotify", podcast: { feedUrl: NPR_FEED } });
    const itunes = w.requests.find((r) => r.url.startsWith("https://itunes.apple.com/search"))!;
    expect(new URL(itunes.url).searchParams.get("term")).toBe("NPR News Now");
    expect(new URL(itunes.url).searchParams.get("entity")).toBe("podcast");
    expect(itunes.headers["user-agent"]).toBeTruthy();
    expect(w.requests.every((r) => !r.url.includes("12pm"))).toBe(true);
  });

  it("resolveSpotify returns the feeds.npr.org url", async () => {
    const w = web({});
    const r = await resolveSpotify({ kind: "spotify", type: "show", id: NPR_SHOW }, { fetch: w.fetch, fetchFeed: nprFeed });
    expect(r?.feedUrl).toBe(NPR_FEED);
  });
});

describe("Spotify lookup failures are not reported as exclusives", () => {
  const cases: [string, Parameters<typeof web>[0], string][] = [
    ["show page returns 503", { page: () => new Response("x", { status: 503 }) }, "Could not reach Spotify, try again"],
    ["show page network error", { page: () => { throw new TypeError("fetch failed"); } }, "Could not reach Spotify, try again"],
    ["iTunes returns 503", { itunes: () => new Response("x", { status: 503 }) }, "Could not reach iTunes, try again"],
    ["iTunes network error", { itunes: () => { throw new TypeError("fetch failed"); } }, "Could not reach iTunes, try again"],
    ["iTunes returns invalid json", { itunes: () => ok("<html>") }, "Could not reach iTunes, try again"],
  ];
  for (const [name, handlers, error] of cases) {
    it(`502 when ${name}`, async () => {
      ctx = await setup({ httpFetch: web(handlers).fetch, fetchFeed: nprFeed });
      const { cookie } = await registerUser(ctx.app);
      const res = await post(ctx, cookie, `https://open.spotify.com/show/${NPR_SHOW}`);
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ error });
      expect(await count(ctx, "podcasts")).toBe(0);
    });
  }

  it("still answers 422 'exclusive' when iTunes simply has no match", async () => {
    ctx = await setup({ httpFetch: web({ itunes: () => ok(JSON.stringify({ resultCount: 0, results: [] })) }).fetch, fetchFeed: nprFeed });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, `https://open.spotify.com/show/${NPR_SHOW}`);
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatch(/Spotify exclusive/);
  });

  it("502 when the matched feed itself cannot be fetched", async () => {
    ctx = await setup({
      httpFetch: web({}).fetch,
      fetchFeed: async () => {
        throw new Error("timeout");
      },
    });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, `https://open.spotify.com/show/${NPR_SHOW}`);
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "Could not reach the podcast's RSS feed, try again" });
  });
});

describe("YouTube import errors (yt-dlp stderr mapping)", () => {
  const BLOCKED = "YouTube blocked this server (experimental feature). Try again later or use an RSS/Spotify link";
  const cases: [string, YtDlpError, number, string][] = [
    ["bot check", new YtDlpError("failed", "ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies-from-browser", "failed"), 422, BLOCKED],
    ["429", new YtDlpError("failed", "ERROR: unable to download video data: HTTP Error 429: Too Many Requests", "failed"), 422, BLOCKED],
    ["login required", new YtDlpError("failed", "ERROR: [youtube] x: LOGIN_REQUIRED", "failed"), 422, BLOCKED],
    ["try again later", new YtDlpError("failed", "ERROR: [youtube] x: This content isn't available, try again later.", "failed"), 422, BLOCKED],
    ["missing", new YtDlpError("yt-dlp is not installed", "", "missing"), 503, "YouTube import is not available on this server (yt-dlp is not installed)"],
    ["private", new YtDlpError("failed", "ERROR: [youtube] x: Private video. Sign in if you've been granted access to this video", "failed"), 422, "This YouTube video is unavailable"],
    ["unavailable", new YtDlpError("failed", "ERROR: [youtube] x: Video unavailable", "failed"), 422, "This YouTube video is unavailable"],
    ["unknown", new YtDlpError("failed", "ERROR: something odd", "failed"), 422, "Could not read this YouTube video"],
    ["timeout", new YtDlpError("timed out", "", "timeout"), 422, "Could not read this YouTube video"],
  ];
  for (const [name, err, status, error] of cases) {
    it(`${name} -> ${status} with experimental flag`, async () => {
      const ytdlp: YtDlpRunner = async () => {
        throw err;
      };
      ctx = await setup({ ytdlp });
      const { cookie } = await registerUser(ctx.app);
      const res = await post(ctx, cookie, `https://youtu.be/${VID}`);
      expect(res.statusCode).toBe(status);
      expect(res.json()).toEqual({ error, experimental: true });
      expect(await count(ctx, "podcasts")).toBe(0);
      expect(await count(ctx, "jobs")).toBe(0);
    });
  }

  it("malformed metadata -> 422 with experimental flag", async () => {
    ctx = await setup({ ytdlp: async () => "not json" });
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, `https://youtu.be/${VID}`);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: "Could not read this YouTube video", experimental: true });
  });

  it("logs the yt-dlp stderr tail server-side (bounded)", async () => {
    const logs: { msg: string; stderrTail: string; kind: string }[] = [];
    const run: YtDlpRunner = async () => {
      throw new YtDlpError("failed", "x".repeat(5000) + "ERROR: [youtube] Sign in to confirm you’re not a bot", "failed");
    };
    await expect(fetchYouTubeVideo(run, VID, (msg, fields) => logs.push({ msg, ...fields }))).rejects.toMatchObject({ status: 422 });
    expect(logs).toHaveLength(1);
    expect(logs[0].stderrTail).toContain("Sign in to confirm");
    expect(logs[0].stderrTail.length).toBeLessThanOrEqual(1000);
    expect(logs[0].kind).toBe("failed");
  });

  it("keeps non-YouTube classification untouched", () => {
    expect(classifyUrl(`https://youtu.be/${VID}`)).toEqual({ kind: "youtube", videoId: VID });
  });
});
