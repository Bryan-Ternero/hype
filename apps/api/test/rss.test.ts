import { describe, expect, it } from "vitest";
import { FeedError, fetchFeed, parseDuration, parseFeed } from "../src/lib/rss.js";
import { feedXml } from "./helpers.js";

describe("rss", () => {
  it("parses durations in seconds, MM:SS and HH:MM:SS", () => {
    expect(parseDuration("1800")).toBe(1800);
    expect(parseDuration("02:03")).toBe(123);
    expect(parseDuration("01:02:03")).toBe(3723);
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration(undefined)).toBeNull();
  });

  it("skips items without audio", async () => {
    const feed = await parseFeed(feedXml);
    expect(feed.episodes.map((e) => e.guid)).toEqual(["ep-2", "ep-1"]);
  });

  it("rejects invalid xml with FeedError", async () => {
    await expect(parseFeed("<html>nope")).rejects.toBeInstanceOf(FeedError);
  });

  it("refuses to fetch feeds on private or loopback hosts (SSRF guard)", async () => {
    for (const url of ["http://localhost:4000/feed", "http://127.0.0.1/feed", "http://192.168.1.10/feed", "http://[::1]/feed"]) {
      await expect(fetchFeed(url)).rejects.toBeInstanceOf(FeedError);
    }
  });
});
