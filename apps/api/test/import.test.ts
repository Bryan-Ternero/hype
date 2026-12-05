import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyUrl, normalizeTitle, titleSimilarity } from "../src/lib/resolve.js";
import { makeDownloadYouTube, YtDlpError, type YtDlpRunner } from "../src/lib/youtube.js";
import { findByKey } from "../src/queue/queue.js";
import { runOnce } from "../src/queue/worker.js";
import { TRANSCRIBE, transcribeHandler, type TranscribeDeps } from "../src/transcription/transcribe-job.js";
import { FEED_URL, registerUser, setup } from "./helpers.js";

const SHOW = "4rOoJ6Egrf8K2IrywzwOMk";
const EP = "0Q86acNRm6V9GYx55SXKwf";
const VID = "dQw4w9WgXcQ";

describe("classifyUrl", () => {
  const ok: [string, unknown][] = [
    ["https://feeds.example.com/podcast.xml", { kind: "rss", url: "https://feeds.example.com/podcast.xml" }],
    [`https://open.spotify.com/show/${SHOW}`, { kind: "spotify", type: "show", id: SHOW }],
    [`https://open.spotify.com/show/${SHOW}?si=abc123`, { kind: "spotify", type: "show", id: SHOW }],
    [`https://open.spotify.com/intl-es/show/${SHOW}`, { kind: "spotify", type: "show", id: SHOW }],
    [`https://open.spotify.com/episode/${EP}?si=x`, { kind: "spotify", type: "episode", id: EP }],
    [`spotify:show:${SHOW}`, { kind: "spotify", type: "show", id: SHOW }],
    [`spotify:episode:${EP}`, { kind: "spotify", type: "episode", id: EP }],
    [`https://www.youtube.com/watch?v=${VID}`, { kind: "youtube", videoId: VID }],
    [`https://youtube.com/watch?v=${VID}&list=PLabc&index=3`, { kind: "youtube", videoId: VID }],
    [`https://m.youtube.com/watch?v=${VID}`, { kind: "youtube", videoId: VID }],
    [`https://youtu.be/${VID}?t=42`, { kind: "youtube", videoId: VID }],
    [`https://www.youtube.com/shorts/${VID}`, { kind: "youtube", videoId: VID }],
    [`  https://youtu.be/${VID}  `, { kind: "youtube", videoId: VID }],
  ];
  it.each(ok)("accepts %s", (input, expected) => {
    expect(classifyUrl(input)).toEqual(expected);
  });

  const bad = [
    "",
    "not a url",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "ftp://example.com/feed",
    "https://www.youtube.com/playlist?list=PLabc",
    "https://www.youtube.com/watch?list=PLabc",
    "https://www.youtube.com/watch?v=short",
    `https://www.youtube.com/watch?v=${VID}x`,
    "https://www.youtube.com/watch?v=$(touch_x)",
    "https://www.youtube.com/watch?v=--exec=bad",
    "https://youtu.be/../../etc",
    "https://youtu.be/",
    "https://www.youtube.com/@channel",
    "https://www.youtube.com/shorts/a;rm -rf",
    `https://open.spotify.com/track/${EP}`,
    "https://open.spotify.com/show/short",
    `https://open.spotify.com/show/${SHOW}/extra`,
    "spotify:track:" + EP,
    "spotify:show:bad id",
  ];
  it.each(bad)("rejects %j", (input) => {
    expect(classifyUrl(input).kind).toBe("invalid");
  });

  it("treats lookalike hosts as plain RSS urls", () => {
    expect(classifyUrl(`https://youtube.com.evil.example/watch?v=${VID}`).kind).toBe("rss");
  });
});

describe("title similarity", () => {
  it("ignores case, accents and punctuation", () => {
    expect(normalizeTitle("  ¡Cómo   Hacer, PODCASTS!  ")).toBe("como hacer podcasts");
    expect(titleSimilarity("El Podcast de Ñoño", "el podcast de nono")).toBe(1);
  });
  it("scores different titles low", () => {
    expect(titleSimilarity("Dev Talks", "Cooking with Pasta")).toBeLessThan(0.3);
  });
});

// ---- fakes ----------------------------------------------------------------

type Ctx = Awaited<ReturnType<typeof setup>>;
let ctx: Ctx | undefined;
afterEach(async () => {
  await ctx?.app.close();
  await ctx?.client.close();
  ctx = undefined;
});

interface FakeWeb {
  requests: string[];
  fetch: typeof fetch;
}
function fakeWeb(opts: { showTitle?: string; episodeTitle?: string; itunes?: unknown[]; episodeShow?: string }): FakeWeb {
  const requests: string[] = [];
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  return {
    requests,
    fetch: (async (input: string | URL) => {
      const url = String(input);
      requests.push(url);
      if (url.startsWith("https://open.spotify.com/oembed")) {
        return opts.episodeTitle ? json({ title: opts.episodeTitle }) : new Response("nope", { status: 404 });
      }
      if (url.startsWith("https://open.spotify.com/embed/show/")) return new Response("nope", { status: 404 }); // falls back to the show page
      if (url.startsWith("https://open.spotify.com/show/")) {
        return opts.showTitle ? new Response(`<meta property="og:title" content="${opts.showTitle}"/>`, { status: 200 }) : new Response("nope", { status: 404 });
      }
      if (url.startsWith("https://open.spotify.com/episode/")) {
        const show = opts.episodeShow;
        return new Response(show ? `<meta property="og:description" content="Listen to this episode from ${show} on Spotify. blah">` : "<html></html>", { status: 200 });
      }
      if (url.startsWith("https://itunes.apple.com/search")) return json({ results: opts.itunes ?? [] });
      throw new Error(`unexpected network call ${url}`);
    }) as typeof fetch,
  };
}

const count = async (c: Ctx, table: string) => (await c.client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n;
const post = (c: Ctx, cookie: string | undefined, url: string) =>
  c.app.inject({ method: "POST", url: "/import", headers: cookie ? { cookie } : {}, payload: { url } });

describe("POST /import", () => {
  it("requires auth", async () => {
    ctx = await setup();
    const res = await post(ctx, undefined, FEED_URL);
    expect(res.statusCode).toBe(401);
    expect(await count(ctx, "podcasts")).toBe(0);
  });

  it("is rate limited like POST /podcasts", async () => {
    ctx = await setup({ rateLimit: { global: 1000, auth: 100, write: 2, windowMs: 60_000 } });
    const { cookie } = await registerUser(ctx.app);
    expect((await post(ctx, cookie, FEED_URL)).statusCode).toBe(201);
    expect((await post(ctx, cookie, FEED_URL)).statusCode).toBe(200);
    const limited = await post(ctx, cookie, FEED_URL);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({ error: "Too many requests" });
  });

  it("rejects invalid input and unsupported links with 400 and stores nothing", async () => {
    ctx = await setup({ ytdlp: async () => { throw new Error("must not run"); } });
    const { cookie } = await registerUser(ctx.app);
    const missing = await ctx.app.inject({ method: "POST", url: "/import", headers: { cookie }, payload: {} });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toEqual({ error: "Invalid input" });
    const playlist = await post(ctx, cookie, "https://www.youtube.com/playlist?list=PLabc");
    expect(playlist.statusCode).toBe(400);
    expect(playlist.json().error).toMatch(/single video/);
    const file = await post(ctx, cookie, "file:///etc/passwd");
    expect(file.statusCode).toBe(400);
    expect(ctx.fetched).toEqual([]);
    expect(await count(ctx, "podcasts")).toBe(0);
  });

  it("imports a plain RSS url like POST /podcasts", async () => {
    ctx = await setup();
    const { cookie } = await registerUser(ctx.app);
    const res = await post(ctx, cookie, FEED_URL);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ kind: "rss", podcast: { title: "Dev Talks", source: "rss" }, episodesImported: 2 });
    expect(res.json()).not.toHaveProperty("experimental");
    expect((await post(ctx, cookie, FEED_URL)).statusCode).toBe(200);
    expect(await count(ctx, "podcasts")).toBe(1);
    const broken = await post(ctx, cookie, "https://broken.example.com/feed");
    expect(broken.statusCode).toBe(422);
    expect(broken.json()).toEqual({ error: "Could not read RSS feed" });
  });

  describe("Spotify", () => {
    const itunes = [
      { collectionName: "Dev Talk Weekly News", feedUrl: "https://other.example.com/feed.xml" },
      { collectionName: "Dev Talks", feedUrl: FEED_URL },
    ];

    it("imports the public RSS feed of a show", async () => {
      const web = fakeWeb({ showTitle: "Dev Talks", itunes });
      ctx = await setup({ httpFetch: web.fetch });
      const { cookie } = await registerUser(ctx.app);
      const res = await post(ctx, cookie, `https://open.spotify.com/intl-es/show/${SHOW}?si=x`);
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body).toMatchObject({ kind: "spotify", podcast: { title: "Dev Talks", feedUrl: FEED_URL }, episodesImported: 2 });
      expect(body).not.toHaveProperty("episodeId");
      expect(ctx.fetched).toEqual([FEED_URL]);
      expect(web.requests[0]).toBe(`https://open.spotify.com/embed/show/${SHOW}`);
      expect(web.requests[1]).toBe(`https://open.spotify.com/show/${SHOW}`);
      expect(web.requests[2]).toContain("https://itunes.apple.com/search?media=podcast");
      expect(web.requests[2]).toContain("term=Dev%20Talks");
      expect((await post(ctx, cookie, `spotify:show:${SHOW}`)).statusCode).toBe(200);
      expect(await count(ctx, "podcasts")).toBe(1);
    });

    it("returns 422 with the exact message for Spotify exclusives and stores nothing", async () => {
      const web = fakeWeb({ showTitle: "Totally Exclusive Show", itunes });
      ctx = await setup({ httpFetch: web.fetch });
      const { cookie } = await registerUser(ctx.app);
      const res = await post(ctx, cookie, `https://open.spotify.com/show/${SHOW}`);
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ error: "This Spotify podcast has no public RSS feed (Spotify exclusive), so it cannot be imported" });
      expect(await count(ctx, "podcasts")).toBe(0);
      expect(await count(ctx, "episodes")).toBe(0);
      expect(ctx.fetched).toEqual([]);
    });

    it("returns 422 when Spotify does not know the link", async () => {
      ctx = await setup({ httpFetch: fakeWeb({}).fetch });
      const { cookie } = await registerUser(ctx.app);
      const res = await post(ctx, cookie, `https://open.spotify.com/show/${SHOW}`);
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ error: "Could not read this Spotify link" });
      expect(await count(ctx, "podcasts")).toBe(0);
    });

    it("returns the matching episode id for an episode link", async () => {
      const web = fakeWeb({ episodeTitle: "Episode 2 - Queues!", episodeShow: "Dev Talks", itunes });
      ctx = await setup({ httpFetch: web.fetch });
      const { cookie } = await registerUser(ctx.app);
      const res = await post(ctx, cookie, `https://open.spotify.com/episode/${EP}`);
      expect(res.statusCode).toBe(201);
      const { episodeId, podcast } = res.json();
      expect(web.requests[2]).toContain("term=Dev%20Talks");
      const eps = (await ctx.app.inject({ method: "GET", url: `/podcasts/${podcast.id}/episodes` })).json().episodes;
      expect(eps.find((e: { id: string }) => e.id === episodeId).title).toBe("Episode 2: Queues");
    });

    it("finds the episode without a show name by checking candidate feeds", async () => {
      const web = fakeWeb({ episodeTitle: "Episode 1: Hello", itunes });
      ctx = await setup({ httpFetch: web.fetch });
      const { cookie } = await registerUser(ctx.app);
      const res = await post(ctx, cookie, `spotify:episode:${EP}`);
      expect(res.statusCode).toBe(201);
      expect(res.json().episodeId).toBeTruthy();
      expect(res.json().podcast.feedUrl).toBe(FEED_URL);
    });
  });

  describe("YouTube", () => {
    const meta = (over: Record<string, unknown> = {}) =>
      JSON.stringify({
        id: VID, title: "Never Gonna Give You Up", channel_id: "UCuAXFkgsw1L7xaCfnd5JJOw", channel: "Rick Astley",
        duration: 213.4, upload_date: "20091025", thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hq.jpg", description: "official", ...over,
      });

    it("creates a youtube podcast + episode, queues transcription and is idempotent", async () => {
      const calls: string[][] = [];
      const ytdlp: YtDlpRunner = async (args) => (calls.push(args), meta());
      ctx = await setup({ ytdlp });
      const { cookie } = await registerUser(ctx.app);
      const res = await post(ctx, cookie, `https://www.youtube.com/watch?v=${VID}&list=PLxyz`);
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body).toMatchObject({
        kind: "youtube",
        experimental: true,
        podcast: { feedUrl: "youtube:channel:UCuAXFkgsw1L7xaCfnd5JJOw", title: "Rick Astley", source: "youtube", imageUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hq.jpg" },
      });
      expect(calls[0]).toEqual(["--dump-single-json", "--no-playlist", "--no-warnings", "--", `https://www.youtube.com/watch?v=${VID}`]);

      const ep = (await ctx.client.query<{ id: string; guid: string; audio_url: string; source: string; duration_sec: number; published_at: Date; title: string }>("select * from episodes")).rows;
      expect(ep).toHaveLength(1);
      expect(ep[0]).toMatchObject({ id: body.episodeId, guid: `youtube:${VID}`, audio_url: `https://www.youtube.com/watch?v=${VID}`, source: "youtube", duration_sec: 213, title: "Never Gonna Give You Up" });
      expect(ep[0].published_at.toISOString()).toBe("2009-10-25T00:00:00.000Z");
      const job = await findByKey(ctx.db, `${TRANSCRIBE}:${body.episodeId}`);
      expect(job).toMatchObject({ type: TRANSCRIBE, status: "queued" });

      const again = await post(ctx, cookie, `https://youtu.be/${VID}`);
      expect(again.statusCode).toBe(200);
      expect(again.json().episodeId).toBe(body.episodeId);
      expect(await count(ctx, "podcasts")).toBe(1);
      expect(await count(ctx, "episodes")).toBe(1);
      expect(await count(ctx, "jobs")).toBe(1);

      // A second video of the same channel reuses the podcast.
      const other = "abcdefghijk";
      ctx.app.ytdlp = async () => meta({ id: other, title: "Another" });
      const second = await post(ctx, cookie, `https://www.youtube.com/shorts/${other}`);
      expect(second.statusCode).toBe(201);
      expect(second.json().podcast.id).toBe(body.podcast.id);
      expect(await count(ctx, "episodes")).toBe(2);
    });

    it("lists the source on episodes", async () => {
      ctx = await setup({ ytdlp: async () => meta() });
      const { cookie } = await registerUser(ctx.app);
      const body = (await post(ctx, cookie, `https://youtu.be/${VID}`)).json();
      const eps = (await ctx.app.inject({ method: "GET", url: `/podcasts/${body.podcast.id}/episodes` })).json().episodes;
      expect(eps[0].source).toBe("youtube");
      await post(ctx, cookie, FEED_URL);
      const rss = (await ctx.client.query<{ source: string }>("select distinct e.source from episodes e join podcasts p on p.id = e.podcast_id where p.source = 'rss'")).rows;
      expect(rss).toEqual([{ source: "rss" }]);
    });

    it("maps yt-dlp failures to errors and stores nothing", async () => {
      ctx = await setup({ ytdlp: async () => { throw new YtDlpError("failed", "ERROR: Sign in to confirm you're not a bot", "failed"); } });
      const { cookie } = await registerUser(ctx.app);
      const blocked = await post(ctx, cookie, `https://youtu.be/${VID}`);
      expect(blocked.statusCode).toBe(422);
      expect(blocked.json()).toEqual({ error: "YouTube blocked this server (experimental feature). Try again later or use an RSS/Spotify link", experimental: true });
      ctx.app.ytdlp = async () => { throw new YtDlpError("yt-dlp is not installed", "", "missing"); };
      expect((await post(ctx, cookie, `https://youtu.be/${VID}`)).statusCode).toBe(503);
      ctx.app.ytdlp = async () => meta({ id: "zzzzzzzzzzz" });
      expect((await post(ctx, cookie, `https://youtu.be/${VID}`)).statusCode).toBe(422);
      expect(await count(ctx, "podcasts")).toBe(0);
      expect(await count(ctx, "jobs")).toBe(0);
    });
  });
});

// ---- download path ---------------------------------------------------------

describe("YouTube download", () => {
  function tmp() {
    return mkdtempSync(join(tmpdir(), "hype-yt-"));
  }

  it("runs yt-dlp with the strict argument list and renames the mp3 to dest", async () => {
    const dir = tmp();
    try {
      const calls: string[][] = [];
      const run: YtDlpRunner = async (args) => {
        calls.push(args);
        writeFileSync(join(dir, "source.mp3"), "mp3");
        return "";
      };
      await makeDownloadYouTube(run)(`https://www.youtube.com/watch?v=${VID}`, join(dir, "source"));
      expect(calls[0]).toEqual([
        "-f", "bestaudio", "-x", "--audio-format", "mp3", "--no-playlist", "--no-warnings",
        "--max-filesize", "300M", "-o", `${join(dir, "source")}.%(ext)s`, "--", `https://www.youtube.com/watch?v=${VID}`,
      ]);
      expect(existsSync(join(dir, "source"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses anything that is not a canonical watch url without running yt-dlp", async () => {
    const run: YtDlpRunner = async () => { throw new Error("must not run"); };
    const dl = makeDownloadYouTube(run);
    for (const url of ["https://www.youtube.com/watch?v=bad;id", "https://evil.example/watch?v=" + VID, "--exec=x", `https://www.youtube.com/watch?v=${VID}&x`.replace(VID, "short")]) {
      await expect(dl(url, "/tmp/never")).rejects.toThrow("Not a valid YouTube video URL");
    }
  });

  it("turns bot-block and 429 errors into the friendly permanent message", async () => {
    for (const stderr of ["ERROR: [youtube] x: Sign in to confirm you're not a bot", "ERROR: unable to download: HTTP Error 429: Too Many Requests"]) {
      const dl = makeDownloadYouTube(async () => { throw new YtDlpError("failed", stderr, "failed"); });
      await expect(dl(`https://www.youtube.com/watch?v=${VID}`, join(tmpdir(), "x"))).rejects.toMatchObject({
        name: "Error",
        message: "YouTube blocked the download from this server (experimental feature)",
      });
    }
  });

  it("fails permanently when no file was produced (over the size limit)", async () => {
    const dl = makeDownloadYouTube(async () => "");
    await expect(dl(`https://www.youtube.com/watch?v=${VID}`, join(tmpdir(), "hype-none-" + Date.now()))).rejects.toThrow(/too large/);
  });

  async function seedYouTubeEpisode(c: Ctx, cookie: string) {
    c.app.ytdlp = async () =>
      JSON.stringify({ id: VID, title: "T", channel_id: "UCabc", channel: "Chan", duration: 60, upload_date: "20240101" });
    return (await post(c, cookie, `https://youtu.be/${VID}`)).json().episodeId as string;
  }
  const silent = { info: () => {}, error: () => {} };
  const deps = (over: Partial<TranscribeDeps>): TranscribeDeps & { calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      download: async (url) => void calls.push(`http ${url}`),
      split: async (_i, dir) => [{ path: join(dir, "chunk-0000.mp3"), offsetSec: 0 }],
      duration: async () => 60,
      transcriber: { model: "fake", transcribe: async () => ({ language: "english", segments: [{ start: 0, end: 2, text: "hi" }] }) },
      ...over,
    };
  };

  it("transcribe handler uses downloadYouTube for YouTube episodes and download for RSS ones", async () => {
    ctx = await setup({ ytdlp: async () => "" });
    const { cookie } = await registerUser(ctx.app);
    const episodeId = await seedYouTubeEpisode(ctx, cookie);
    const d = deps({ downloadYouTube: async (url) => void d.calls.push(`yt ${url}`) });
    expect(await runOnce(ctx.db, { [TRANSCRIBE]: transcribeHandler(d) }, silent)).toBe("done");
    expect(d.calls).toEqual([`yt https://www.youtube.com/watch?v=${VID}`]);
    expect((await findByKey(ctx.db, `${TRANSCRIBE}:${episodeId}`))?.status).toBe("done");

    await post(ctx, cookie, FEED_URL);
    const rssEp = (await ctx.client.query<{ id: string }>("select id from episodes where source = 'rss' limit 1")).rows[0].id;
    await ctx.app.inject({ method: "POST", url: `/episodes/${rssEp}/transcribe`, headers: { cookie } });
    const d2 = deps({ downloadYouTube: async () => { throw new Error("must not be used"); } });
    expect(await runOnce(ctx.db, { [TRANSCRIBE]: transcribeHandler(d2) }, silent)).toBe("done");
    expect(d2.calls).toHaveLength(1);
    expect(d2.calls[0]).toMatch(/^http https:\/\/cdn\.example\.com\//);
  });

  it("a bot-blocked YouTube download fails the job at once with the friendly message", async () => {
    ctx = await setup({ ytdlp: async () => "" });
    const { cookie } = await registerUser(ctx.app);
    const episodeId = await seedYouTubeEpisode(ctx, cookie);
    const downloadYouTube = makeDownloadYouTube(async () => { throw new YtDlpError("failed", "Sign in to confirm you're not a bot", "failed"); });
    expect(await runOnce(ctx.db, { [TRANSCRIBE]: transcribeHandler(deps({ downloadYouTube })) }, silent)).toBe("failed");
    const job = await findByKey(ctx.db, `${TRANSCRIBE}:${episodeId}`);
    expect(job).toMatchObject({ status: "failed", attempts: 1, lastError: "YouTube blocked the download from this server (experimental feature)" });
    const t = await ctx.app.inject({ method: "GET", url: `/episodes/${episodeId}/transcript` });
    expect(t.json().job.error).toBe("YouTube blocked the download from this server (experimental feature)");
  });
});
