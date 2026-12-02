import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { FeedError, fetchFeed, isPrivateAddress, parseFeed } from "../src/lib/rss.js";
import { setup } from "./helpers.js";

describe("SSRF address guard", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.0.1", "172.16.0.1", "100.64.0.1", "0.0.0.0",
    "198.18.0.1", "192.0.0.1", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fc00::1", "fd12::1", "fe80::1", "fe90::1", "febf::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::7f00:1",
  ])("blocks %s", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["8.8.8.8", "151.101.1.1", "2606:4700::1111", "::ffff:808:808"])("allows public %s", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });

  it("rejects hex-form IPv4-mapped IPv6 URLs", async () => {
    await expect(fetchFeed("http://[::ffff:127.0.0.1]/feed")).rejects.toBeInstanceOf(FeedError);
    await expect(fetchFeed("http://[::ffff:a9fe:a9fe]/latest")).rejects.toBeInstanceOf(FeedError);
  });
});

describe("feed URL fields", () => {
  it("drops non-http(s) image and site links", async () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>X</title><link>javascript:alert(1)</link>
      <image><url>data:image/png;base64,AAAA</url></image></channel></rss>`;
    const feed = await parseFeed(xml);
    expect(feed.siteUrl).toBeNull();
    expect(feed.imageUrl).toBeNull();
  });
});

describe("deploy hardening config", () => {
  it("TRUST_PROXY takes a hop count; 'true' means one hop, unset means none", () => {
    expect(loadConfig({}).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: "true" }).trustProxy).toBe(1);
    expect(loadConfig({ TRUST_PROXY: "2" }).trustProxy).toBe(2);
  });

  it("disables /metrics in production unless METRICS_TOKEN is set", () => {
    const secret = "x".repeat(40);
    expect(loadConfig({ NODE_ENV: "production", JWT_SECRET: secret }).metricsEnabled).toBe(false);
    expect(loadConfig({ NODE_ENV: "production", JWT_SECRET: secret, METRICS_TOKEN: "t" }).metricsEnabled).toBe(true);
    expect(loadConfig({}).metricsEnabled).toBe(true);
  });

  it("trustProxy=1 uses the address seen by the single trusted proxy, ignoring spoofed entries", async () => {
    const ctx = await setup({ trustProxy: 1 });
    // The rate limiter keys on req.ip: spoofing the left-most X-Forwarded-For must not grant a fresh bucket.
    const login = (xff: string) =>
      ctx.app.inject({
        method: "POST",
        url: "/auth/login",
        remoteAddress: "10.0.0.1",
        headers: { "x-forwarded-for": xff },
        payload: { email: "a@b.co", password: "wrongpass1" },
      });
    try {
      let last = 0;
      for (let i = 0; i < 12; i++) last = (await login(`6.6.6.${i}, 9.9.9.9`)).statusCode;
      expect(last).toBe(429);
      expect((await login("1.1.1.1, 8.8.8.8")).statusCode).toBe(401);
    } finally {
      await ctx.app.close();
      await ctx.client.close();
    }
  });

  it("a disabled metrics route returns 404", async () => {
    const ctx = await setup({ metricsEnabled: false });
    try {
      expect((await ctx.app.inject({ method: "GET", url: "/metrics" })).statusCode).toBe(404);
    } finally {
      await ctx.app.close();
      await ctx.client.close();
    }
  });
});
