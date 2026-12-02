import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clips, episodes, podcasts, type TranscriptSegment } from "../src/db/schema.js";
import { saveTranscript } from "../src/transcription/store.js";
import { registerUser, setup } from "./helpers.js";

let ctx: Awaited<ReturnType<typeof setup>>;
let ana: string;
let bob: string;
let counter = 0;

beforeEach(async () => {
  ctx = await setup();
  ana = (await registerUser(ctx.app, "ana@example.com")).cookie;
  bob = (await registerUser(ctx.app, "bob@example.com")).cookie;
});
afterEach(async () => {
  await ctx.app.close();
  await ctx.client.close();
});

async function seedPodcast(title: string) {
  const [podcast] = await ctx.db.insert(podcasts).values({ feedUrl: `https://x.example/${title}-${counter++}.xml`, title }).returning();
  const [episode] = await ctx.db
    .insert(episodes)
    .values({ podcastId: podcast.id, guid: `g-${counter++}`, title: `${title} episode`, audioUrl: `https://cdn.example/${title}.mp3` })
    .returning();
  return { podcast, episode };
}

/** Clip created `minutesAgo` minutes in the past (explicit timestamps make ordering deterministic). */
async function seedClip(episodeId: string, title: string, minutesAgo: number, summary = "summary") {
  const [clip] = await ctx.db
    .insert(clips)
    .values({
      episodeId,
      startSec: 10 * counter++,
      endSec: 10 * counter + 40,
      title,
      summary,
      topics: [],
      score: 5,
      audioKey: "00000000-0000-4000-8000-000000000000.mp3",
      captions: [{ start: 0, end: 2, text: `caption ${title}` }],
      createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, 0) - minutesAgo * 60_000),
    })
    .returning();
  return clip;
}

const get = (url: string, cookie?: string) => ctx.app.inject({ method: "GET", url, headers: cookie ? { cookie } : {} });
const send = (method: "PUT" | "DELETE", url: string, cookie?: string) => ctx.app.inject({ method, url, headers: cookie ? { cookie } : {} });
const titles = (body: { clips: { title: string }[] }) => body.clips.map((c) => c.title);
const NO_SUCH = "11111111-1111-4111-8111-111111111111";

describe("GET /feed", () => {
  it("lists clips newest first with podcast, episode, audio and anonymous flags", async () => {
    const { podcast, episode } = await seedPodcast("Alpha");
    await seedClip(episode.id, "old", 30);
    await seedClip(episode.id, "new", 5);
    const res = await get("/feed");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(titles(body)).toEqual(["new", "old"]);
    expect(body.nextCursor).toBeNull();
    expect(body.clips[0]).toMatchObject({
      title: "new",
      audioUrl: "/media/00000000-0000-4000-8000-000000000000.mp3",
      captions: [{ start: 0, end: 2, text: "caption new" }],
      likeCount: 0,
      liked: false,
      saved: false,
      episode: { id: episode.id, title: "Alpha episode", audioUrl: "https://cdn.example/Alpha.mp3" },
      podcast: { id: podcast.id, title: "Alpha" },
    });
  });

  it("pages with an opaque cursor without duplicates or gaps, even with equal timestamps", async () => {
    const { episode } = await seedPodcast("Alpha");
    for (const [name, mins] of [["c0", 1], ["c1", 2], ["c2", 3], ["c3", 3], ["c4", 3], ["c5", 4], ["c6", 5]] as const) {
      await seedClip(episode.id, name, mins);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await get(`/feed?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.clips.length).toBeLessThanOrEqual(3);
      seen.push(...titles(body));
      cursor = body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect(seen[0]).toBe("c0");
    expect(seen[1]).toBe("c1");
    expect(seen.slice(2, 5).sort()).toEqual(["c2", "c3", "c4"]);
    expect(seen.slice(5)).toEqual(["c5", "c6"]);
  });

  it("returns nextCursor null when the last page is exactly full", async () => {
    const { episode } = await seedPodcast("Alpha");
    await seedClip(episode.id, "a", 1);
    await seedClip(episode.id, "b", 2);
    const body = (await get("/feed?limit=2")).json();
    expect(titles(body)).toEqual(["a", "b"]);
    expect(body.nextCursor).toBeNull();
  });

  it("rejects invalid limit, mode and cursor with 400", async () => {
    for (const q of ["limit=0", "limit=51", "limit=abc", "mode=hot", "cursor=garbage", "cursor="]) {
      const res = await get(`/feed?${q}`);
      expect(res.statusCode, q).toBe(400);
      expect(res.json()).toEqual({ error: "Invalid input" });
    }
  });

  it("following mode requires auth and only shows followed podcasts", async () => {
    const a = await seedPodcast("Alpha");
    const b = await seedPodcast("Beta");
    await seedClip(a.episode.id, "alpha-clip", 10);
    await seedClip(b.episode.id, "beta-clip", 5);

    const anon = await get("/feed?mode=following");
    expect(anon.statusCode).toBe(401);
    expect(anon.json()).toEqual({ error: "Unauthorized" });

    expect(titles((await get("/feed?mode=following", ana)).json())).toEqual([]);
    await send("PUT", `/podcasts/${a.podcast.id}/follow`, ana);
    expect(titles((await get("/feed?mode=following", ana)).json())).toEqual(["alpha-clip"]);
    expect(titles((await get("/feed?mode=following", bob)).json())).toEqual([]);
    expect(titles((await get("/feed?mode=latest", ana)).json())).toEqual(["beta-clip", "alpha-clip"]);
  });

  it("reports likeCount and per-user liked/saved flags", async () => {
    const { episode } = await seedPodcast("Alpha");
    const clip = await seedClip(episode.id, "c", 1);
    await send("PUT", `/clips/${clip.id}/like`, ana);
    await send("PUT", `/clips/${clip.id}/like`, bob);
    await send("PUT", `/clips/${clip.id}/save`, ana);
    const forAna = (await get("/feed", ana)).json().clips[0];
    expect(forAna).toMatchObject({ likeCount: 2, liked: true, saved: true });
    const forBob = (await get("/feed", bob)).json().clips[0];
    expect(forBob).toMatchObject({ likeCount: 2, liked: true, saved: false });
    const anon = (await get("/feed")).json().clips[0];
    expect(anon).toMatchObject({ likeCount: 2, liked: false, saved: false });
    // A bad session cookie on a public route behaves like anonymous, never 401.
    const bad = await get("/feed", "hype_session=not-a-token");
    expect(bad.statusCode).toBe(200);
    expect(bad.json().clips[0]).toMatchObject({ liked: false, saved: false });
  });
});

describe("likes and saves", () => {
  for (const [action, flag] of [["like", "liked"], ["save", "saved"]] as const) {
    describe(`/clips/:id/${action}`, () => {
      it("requires auth", async () => {
        const { episode } = await seedPodcast("Alpha");
        const clip = await seedClip(episode.id, "c", 1);
        for (const method of ["PUT", "DELETE"] as const) {
          const res = await send(method, `/clips/${clip.id}/${action}`);
          expect(res.statusCode).toBe(401);
          expect(res.json()).toEqual({ error: "Unauthorized" });
        }
        expect((await get("/feed")).json().clips[0].likeCount).toBe(0);
      });

      it("is idempotent and returns the count", async () => {
        const { episode } = await seedPodcast("Alpha");
        const clip = await seedClip(episode.id, "c", 1);
        const url = `/clips/${clip.id}/${action}`;
        const first = await send("PUT", url, ana);
        expect(first.statusCode).toBe(200);
        expect(first.json()).toEqual({ [flag]: true, likeCount: action === "like" ? 1 : 0 });
        expect((await send("PUT", url, ana)).json()).toEqual({ [flag]: true, likeCount: action === "like" ? 1 : 0 });
        const other = await send("PUT", url, bob);
        expect(other.json()).toEqual({ [flag]: true, likeCount: action === "like" ? 2 : 0 });
        const del = await send("DELETE", url, ana);
        expect(del.statusCode).toBe(200);
        expect(del.json()).toEqual({ [flag]: false, likeCount: action === "like" ? 1 : 0 });
        expect((await send("DELETE", url, ana)).json()).toEqual({ [flag]: false, likeCount: action === "like" ? 1 : 0 });
      });

      it("404s for an unknown clip and changes nothing", async () => {
        const { episode } = await seedPodcast("Alpha");
        const clip = await seedClip(episode.id, "c", 1);
        await send("PUT", `/clips/${clip.id}/${action}`, bob);
        for (const id of [NO_SUCH, "not-a-uuid"]) {
          for (const method of ["PUT", "DELETE"] as const) {
            const res = await send(method, `/clips/${id}/${action}`, ana);
            expect(res.statusCode).toBe(404);
            expect(res.json()).toEqual({ error: "Clip not found" });
          }
        }
        const table = action === "like" ? "likes" : "saves";
        expect((await ctx.client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n).toBe(1);
      });
    });
  }

  it("GET /me/saved requires auth and lists the user's saved clips, most recently saved first, paginated", async () => {
    const { episode } = await seedPodcast("Alpha");
    const c1 = await seedClip(episode.id, "c1", 1);
    const c2 = await seedClip(episode.id, "c2", 2);
    const c3 = await seedClip(episode.id, "c3", 3);
    await seedClip(episode.id, "never-saved", 4);

    const anon = await get("/me/saved");
    expect(anon.statusCode).toBe(401);
    expect(anon.json()).toEqual({ error: "Unauthorized" });
    expect(titles((await get("/me/saved", ana)).json())).toEqual([]);

    for (const c of [c2, c3, c1]) await send("PUT", `/clips/${c.id}/save`, ana);
    await send("PUT", `/clips/${c1.id}/save`, bob);

    const all = (await get("/me/saved", ana)).json();
    expect(titles(all)).toEqual(["c1", "c3", "c2"]);
    expect(all.clips[0]).toMatchObject({ saved: true, liked: false, podcast: { title: "Alpha" } });
    expect(titles((await get("/me/saved", bob)).json())).toEqual(["c1"]);

    const p1 = (await get("/me/saved?limit=2", ana)).json();
    expect(titles(p1)).toEqual(["c1", "c3"]);
    expect(p1.nextCursor).toEqual(expect.any(String));
    const p2 = (await get(`/me/saved?limit=2&cursor=${encodeURIComponent(p1.nextCursor)}`, ana)).json();
    expect(titles(p2)).toEqual(["c2"]);
    expect(p2.nextCursor).toBeNull();

    await send("DELETE", `/clips/${c3.id}/save`, ana);
    expect(titles((await get("/me/saved", ana)).json())).toEqual(["c1", "c2"]);
  });
});

describe("follows", () => {
  it("requires auth, 404s unknown podcasts and is idempotent", async () => {
    const { podcast } = await seedPodcast("Alpha");
    const url = `/podcasts/${podcast.id}/follow`;
    for (const method of ["PUT", "DELETE"] as const) {
      const res = await send(method, url);
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "Unauthorized" });
    }
    await send("PUT", url, bob);
    for (const id of [NO_SUCH, "nope"]) {
      for (const method of ["PUT", "DELETE"] as const) {
        const res = await send(method, `/podcasts/${id}/follow`, ana);
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: "Podcast not found" });
      }
    }
    expect((await get(`/podcasts/${podcast.id}`)).json().podcast.followerCount).toBe(1);

    expect((await send("PUT", url, ana)).json()).toEqual({ following: true, followerCount: 2 });
    expect((await send("PUT", url, ana)).json()).toEqual({ following: true, followerCount: 2 });
    expect((await send("DELETE", url, ana)).json()).toEqual({ following: false, followerCount: 1 });
    expect((await send("DELETE", url, ana)).json()).toEqual({ following: false, followerCount: 1 });
  });

  it("exposes followerCount and following on /podcasts and /podcasts/:id (optional auth)", async () => {
    const a = await seedPodcast("Alpha");
    const b = await seedPodcast("Beta");
    await send("PUT", `/podcasts/${a.podcast.id}/follow`, ana);
    await send("PUT", `/podcasts/${a.podcast.id}/follow`, bob);
    await send("PUT", `/podcasts/${b.podcast.id}/follow`, bob);

    const byTitle = (body: { podcasts: { title: string }[] }) => Object.fromEntries(body.podcasts.map((p) => [p.title, p]));
    const asAna = byTitle((await get("/podcasts", ana)).json());
    expect(asAna.Alpha).toMatchObject({ followerCount: 2, following: true, episodeCount: 1 });
    expect(asAna.Beta).toMatchObject({ followerCount: 1, following: false, episodeCount: 1 });
    const anon = byTitle((await get("/podcasts")).json());
    expect(anon.Alpha).toMatchObject({ followerCount: 2, following: false });

    expect((await get(`/podcasts/${a.podcast.id}`, ana)).json().podcast).toMatchObject({ followerCount: 2, following: true });
    expect((await get(`/podcasts/${b.podcast.id}`, ana)).json().podcast).toMatchObject({ followerCount: 1, following: false });
    const pub = await get(`/podcasts/${a.podcast.id}`);
    expect(pub.statusCode).toBe(200);
    expect(pub.json().podcast).toMatchObject({ followerCount: 2, following: false });
    expect((await get(`/podcasts/${a.podcast.id}`, "hype_session=bad")).statusCode).toBe(200);
  });

  it("cascades: deleting a clip or podcast removes its likes, saves and follows", async () => {
    const { podcast, episode } = await seedPodcast("Alpha");
    const clip = await seedClip(episode.id, "c", 1);
    await send("PUT", `/clips/${clip.id}/like`, ana);
    await send("PUT", `/clips/${clip.id}/save`, ana);
    await send("PUT", `/podcasts/${podcast.id}/follow`, ana);
    await ctx.client.query("delete from podcasts");
    for (const t of ["likes", "saves", "follows"]) {
      expect((await ctx.client.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0].n, t).toBe(0);
    }
  });
});

describe("GET /search", () => {
  const segs = (...texts: string[]): TranscriptSegment[] => texts.map((text, i) => ({ start: i * 10 + 0.5, end: i * 10 + 10, text }));

  it("rejects missing, too short and too long queries", async () => {
    for (const q of ["", "a", " a ", "x".repeat(201)]) {
      const res = await get(`/search?q=${encodeURIComponent(q)}`);
      expect(res.statusCode, JSON.stringify(q.slice(0, 5))).toBe(400);
      expect(res.json()).toEqual({ error: "Invalid input" });
    }
    expect((await get("/search")).statusCode).toBe(400);
    expect((await get("/search?q=ok&limit=0")).statusCode).toBe(400);
    expect((await get("/search?q=ok&limit=51")).statusCode).toBe(400);
    expect((await get(`/search?q=${"x".repeat(200)}`)).statusCode).toBe(200);
  });

  it("finds a phrase inside a transcript segment and returns its start time and a highlighted snippet", async () => {
    const a = await seedPodcast("Alpha");
    const b = await seedPodcast("Beta");
    await saveTranscript(ctx.db, a.episode.id, { language: "en", model: "m", audioSeconds: 60, processingMs: 1, segments: segs("welcome to the show", "today we talk about quantum computing and chips", "thanks for listening") });
    await saveTranscript(ctx.db, b.episode.id, { language: "en", model: "m", audioSeconds: 60, processingMs: 1, segments: segs("nothing relevant here", "cooking pasta") });

    const body = (await get("/search?q=quantum")).json();
    expect(body.clips).toEqual([]);
    expect(body.moments).toHaveLength(1);
    expect(body.moments[0]).toMatchObject({
      episodeId: a.episode.id,
      episodeTitle: "Alpha episode",
      podcastTitle: "Alpha",
      audioUrl: "https://cdn.example/Alpha.mp3",
      start: 10.5,
    });
    expect(body.moments[0].snippet).toContain("<mark>quantum</mark>");

    const phrase = (await get(`/search?q=${encodeURIComponent('"quantum computing"')}`)).json();
    expect(phrase.moments.map((m: { start: number }) => m.start)).toEqual([10.5]);
    const miss = (await get(`/search?q=${encodeURIComponent('"computing quantum"')}`)).json();
    expect(miss).toEqual({ clips: [], moments: [] });
    expect((await get("/search?q=zzzzzz")).json()).toEqual({ clips: [], moments: [] });
  });

  it("ranks the stronger match first and honours limit", async () => {
    const a = await seedPodcast("Alpha");
    await saveTranscript(ctx.db, a.episode.id, {
      language: "en", model: "m", audioSeconds: 60, processingMs: 1,
      segments: segs("one mention of rockets in a long sentence about many other unrelated topics today", "rockets rockets rockets", "rockets and space"),
    });
    const starts = (await get("/search?q=rockets")).json().moments.map((m: { start: number }) => m.start);
    expect(starts).toHaveLength(3);
    expect(starts[0]).toBe(10.5);
    expect(starts.sort()).toEqual([0.5, 10.5, 20.5]);
    expect((await get("/search?q=rockets&limit=2")).json().moments).toHaveLength(2);
  });

  it("replaces moments when a transcript is stored again", async () => {
    const a = await seedPodcast("Alpha");
    const base = { language: "en", model: "m", audioSeconds: 60, processingMs: 1 };
    await saveTranscript(ctx.db, a.episode.id, { ...base, segments: segs("old content about llamas") });
    await saveTranscript(ctx.db, a.episode.id, { ...base, segments: segs("new content about alpacas") });
    expect((await get("/search?q=llamas")).json().moments).toEqual([]);
    expect((await get("/search?q=alpacas")).json().moments).toHaveLength(1);
  });

  it("finds clips by title or summary with feed fields", async () => {
    const a = await seedPodcast("Alpha");
    await seedClip(a.episode.id, "The history of espresso", 1, "How coffee conquered Europe");
    await seedClip(a.episode.id, "Unrelated", 2, "A talk about espresso machines and espresso beans");
    await seedClip(a.episode.id, "Nothing", 3, "Nope");
    const clipsByTitle = (await get("/search?q=espresso", ana)).json();
    expect(titles(clipsByTitle).sort()).toEqual(["The history of espresso", "Unrelated"]);
    expect(clipsByTitle.clips[0]).toMatchObject({ liked: false, saved: false, likeCount: 0, podcast: { title: "Alpha" }, audioUrl: expect.stringContaining("/media/") });
    expect(titles((await get("/search?q=coffee")).json())).toEqual(["The history of espresso"]);
  });

  it("the search migration backfills segments of transcripts stored before it", async () => {
    const a = await seedPodcast("Alpha");
    await ctx.client.query("insert into transcripts (episode_id, text, segments, model) values ($1, $2, $3, $4)", [
      a.episode.id, "x", JSON.stringify(segs("first words", "the zebra crossing")), "m",
    ]);
    const sql = readFileSync(new URL("../drizzle/0004_search.sql", import.meta.url), "utf8").split("--> statement-breakpoint")[0];
    await ctx.client.query(sql);
    const body = (await get("/search?q=zebra")).json();
    expect(body.moments).toMatchObject([{ episodeId: a.episode.id, start: 10.5 }]);
  });
});
