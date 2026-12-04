import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStorage, postgresStorage } from "../src/clips/storage.js";
import { loadConfig } from "../src/config.js";
import { media } from "../src/db/schema.js";
import { setup } from "./helpers.js";

const KEY = "11111111-1111-1111-1111-111111111111.mp3";
const collect = async (s: AsyncIterable<Buffer | string>) => {
  const parts: Buffer[] = [];
  for await (const c of s) parts.push(Buffer.from(c));
  return Buffer.concat(parts);
};

let ctx: Awaited<ReturnType<typeof setup>>;
let dir: string;
beforeEach(async () => {
  ctx = await setup({}, { postgresStorage: true });
  dir = mkdtempSync(join(tmpdir(), "hype-pgmedia-"));
});
afterEach(async () => {
  await ctx.app.close();
  rmSync(dir, { recursive: true, force: true });
});

const file = (name: string, content: string | Buffer) => {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
};

describe("postgres storage", () => {
  it("saves, sizes and reads whole objects", async () => {
    const data = Buffer.from([0, 255, 1, 2, 3, 128, 10, 13]);
    await ctx.storage.save(KEY, file("a.mp3", data));
    expect(await ctx.storage.size(KEY)).toBe(8);
    expect(await collect(ctx.storage.read(KEY))).toEqual(data);
    const [row] = await ctx.db.select().from(media);
    expect(row).toMatchObject({ key: KEY, contentType: "audio/mpeg", size: 8 });
  });

  it("reads inclusive byte ranges", async () => {
    await ctx.storage.save(KEY, file("a.mp3", "0123456789"));
    expect((await collect(ctx.storage.read(KEY, { start: 0, end: 4 }))).toString()).toBe("01234");
    expect((await collect(ctx.storage.read(KEY, { start: 7, end: 9 }))).toString()).toBe("789");
    expect((await collect(ctx.storage.read(KEY, { start: 3, end: 3 }))).toString()).toBe("3");
  });

  it("reads large objects in full across chunks", async () => {
    const big = Buffer.alloc(700_000, 7);
    big[699_999] = 9;
    await ctx.storage.save(KEY, file("big.mp3", big));
    expect(await collect(ctx.storage.read(KEY))).toEqual(big);
    expect(await collect(ctx.storage.read(KEY, { start: 300_000, end: 699_999 }))).toEqual(big.subarray(300_000));
  });

  it("overwrites on save with the same key", async () => {
    await ctx.storage.save(KEY, file("a.mp3", "old"));
    await ctx.storage.save(KEY, file("b.mp3", "newer"));
    expect(await ctx.storage.size(KEY)).toBe(5);
    expect((await collect(ctx.storage.read(KEY))).toString()).toBe("newer");
  });

  it("removes objects and tolerates unknown keys", async () => {
    await ctx.storage.save(KEY, file("a.mp3", "abc"));
    await ctx.storage.remove(KEY);
    expect(await ctx.storage.size(KEY)).toBeNull();
    await expect(ctx.storage.remove(KEY)).resolves.toBeUndefined();
  });

  it("only accepts generated keys", async () => {
    const src = file("a.mp3", "abc");
    await expect(ctx.storage.save("../evil.mp3", src)).rejects.toThrow(/key/i);
    await expect(ctx.storage.remove("../evil.mp3")).rejects.toThrow(/key/i);
    expect(() => ctx.storage.read("../evil.mp3")).toThrow(/key/i);
    expect(await ctx.storage.size("../evil.mp3")).toBeNull();
    expect(await ctx.db.select().from(media)).toEqual([]);
  });
});

describe("GET /media/:key with the postgres driver", () => {
  it("serves full, range (206), unsatisfiable (416) and rejects traversal (404)", async () => {
    await ctx.storage.save(KEY, file("a.mp3", "audio 30-80"));
    const full = await ctx.app.inject({ method: "GET", url: `/media/${KEY}` });
    expect(full.statusCode).toBe(200);
    expect(full.headers["content-type"]).toBe("audio/mpeg");
    expect(full.body).toBe("audio 30-80");
    const part = await ctx.app.inject({ method: "GET", url: `/media/${KEY}`, headers: { range: "bytes=0-4" } });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 0-4/11");
    expect(part.body).toBe("audio");
    const bad = await ctx.app.inject({ method: "GET", url: `/media/${KEY}`, headers: { range: "bytes=-" } });
    expect(bad.statusCode).toBe(416);
    expect(bad.headers["content-range"]).toBe("bytes */11");
    for (const key of ["..%2F..%2Fpackage.json", "%2e%2e%2fsecret.txt", "..%5Csecret.txt", "x.mp3", "22222222-2222-2222-2222-222222222222.mp3"]) {
      expect((await ctx.app.inject({ method: "GET", url: `/media/${key}` })).statusCode, key).toBe(404);
    }
  });
});

describe("STORAGE_DRIVER", () => {
  it("defaults to disk and accepts postgres", () => {
    expect(loadConfig({}).storageDriver).toBe("disk");
    expect(loadConfig({ STORAGE_DRIVER: "postgres" }).storageDriver).toBe("postgres");
    expect(() => loadConfig({ STORAGE_DRIVER: "s3" })).toThrow(/STORAGE_DRIVER/);
  });

  it("createStorage picks the driver", async () => {
    const config = loadConfig({ STORAGE_DRIVER: "postgres" });
    const storage = createStorage(config, ctx.db);
    await storage.save(KEY, file("a.mp3", "zz"));
    expect(await ctx.storage.size(KEY)).toBe(2);
  });
});

describe("GET /", () => {
  it("returns a friendly JSON pointer to the app", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ name: "Hype API", app: "http://localhost:3000", health: "/health" });
  });
});

describe("postgresStorage export", () => {
  it("is a factory over a Db", () => {
    expect(typeof postgresStorage).toBe("function");
  });
});
