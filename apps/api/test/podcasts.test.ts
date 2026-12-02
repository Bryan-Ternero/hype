import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FEED_URL, registerUser, setup } from "./helpers.js";

let ctx: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  ctx = await setup();
});
afterEach(async () => {
  await ctx.app.close();
  await ctx.client.close();
});

const count = async (table: "podcasts" | "episodes") =>
  (await ctx.client.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n;

async function importFeed(cookie: string, feedUrl = FEED_URL) {
  return ctx.app.inject({ method: "POST", url: "/podcasts", headers: { cookie }, payload: { feedUrl } });
}

describe("podcasts", () => {
  it("requires auth to import", async () => {
    const res = await ctx.app.inject({ method: "POST", url: "/podcasts", payload: { feedUrl: FEED_URL } });
    expect(res.statusCode).toBe(401);
    expect(await count("podcasts")).toBe(0);
  });

  it("imports a feed with its playable episodes", async () => {
    const { cookie } = await registerUser(ctx.app);
    const res = await importFeed(cookie);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.podcast).toMatchObject({
      title: "Dev Talks",
      author: "Ana Dev",
      imageUrl: "https://devtalks.example.com/cover.jpg",
      feedUrl: FEED_URL,
    });
    expect(body.episodesImported).toBe(2);
    expect(await count("episodes")).toBe(2);
  });

  it("re-importing the same feed refreshes instead of duplicating", async () => {
    const { cookie } = await registerUser(ctx.app);
    await importFeed(cookie);
    const again = await importFeed(cookie);
    expect(again.statusCode).toBe(200);
    expect(await count("podcasts")).toBe(1);
    expect(await count("episodes")).toBe(2);
  });

  it("rejects non-http urls with 400 without fetching", async () => {
    const { cookie } = await registerUser(ctx.app);
    const res = await importFeed(cookie, "file:///etc/passwd");
    expect(res.statusCode).toBe(400);
    expect(ctx.fetched).toEqual([]);
    expect(await count("podcasts")).toBe(0);
  });

  it("returns 422 when the feed cannot be read and stores nothing", async () => {
    const { cookie } = await registerUser(ctx.app);
    const res = await importFeed(cookie, "https://broken.example.com/feed");
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: "Could not read RSS feed" });
    expect(await count("podcasts")).toBe(0);
  });

  it("lists podcasts with episode counts and episodes newest first with pagination", async () => {
    const { cookie } = await registerUser(ctx.app);
    const id = (await importFeed(cookie)).json().podcast.id;
    const list = await ctx.app.inject({ method: "GET", url: "/podcasts" });
    expect(list.statusCode).toBe(200);
    expect(list.json().podcasts).toEqual([expect.objectContaining({ id, title: "Dev Talks", episodeCount: 2 })]);

    const detail = await ctx.app.inject({ method: "GET", url: `/podcasts/${id}` });
    expect(detail.json().podcast).toMatchObject({ id, title: "Dev Talks" });
    expect(detail.json().podcast).not.toHaveProperty("importedBy");

    const page1 = await ctx.app.inject({ method: "GET", url: `/podcasts/${id}/episodes?limit=1` });
    expect(page1.json().episodes.map((e: { title: string }) => e.title)).toEqual(["Episode 2: Queues"]);
    expect(page1.json().episodes[0].durationSec).toBe(3723);
    expect(page1.json().nextOffset).toBe(1);
    const page2 = await ctx.app.inject({ method: "GET", url: `/podcasts/${id}/episodes?limit=1&offset=1` });
    expect(page2.json().episodes[0]).toMatchObject({ title: "Episode 1: Hello", durationSec: 1800 });
    expect(page2.json().nextOffset).toBeNull();
  });

  it("returns 404 for unknown or malformed podcast ids", async () => {
    for (const id of ["00000000-0000-0000-0000-000000000000", "not-a-uuid"]) {
      const res = await ctx.app.inject({ method: "GET", url: `/podcasts/${id}` });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Podcast not found" });
    }
  });
});
