import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Readable } from "node:stream";
import { eq, sql } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { media } from "../db/schema.js";

/** Where cut clips live. Local disk today; an S3/R2 implementation can plug in later. */
export interface Storage {
  save(key: string, sourcePath: string): Promise<void>;
  remove(key: string): Promise<void>;
  /** Size in bytes, or null when the key is not safe or does not exist. */
  size(key: string): Promise<number | null>;
  read(key: string, range?: { start: number; end: number }): Readable;
}

const SAFE_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp3$/;

/** Only generated names (`<uuid>.mp3`) are valid keys, so a key can never escape the storage directory. */
export const isSafeKey = (key: string) => SAFE_KEY.test(key);
export const newMediaKey = () => `${randomUUID()}.mp3`;
export const contentTypeFor = (_key: string) => "audio/mpeg";

function assertSafe(key: string) {
  if (!isSafeKey(key)) throw new Error(`Invalid storage key: ${key}`);
}

export function localStorage(dir: string): Storage {
  return {
    async save(key, sourcePath) {
      assertSafe(key);
      await mkdir(dir, { recursive: true });
      await copyFile(sourcePath, join(dir, key));
    },
    async remove(key) {
      assertSafe(key);
      await rm(join(dir, key), { force: true });
    },
    async size(key) {
      if (!isSafeKey(key)) return null;
      try {
        const s = await stat(join(dir, key));
        return s.isFile() ? s.size : null;
      } catch {
        return null;
      }
    },
    read(key, range) {
      assertSafe(key);
      return createReadStream(join(dir, key), range);
    },
  };
}

/** Bytes per query when streaming a whole object, so memory stays bounded. */
const CHUNK = 256 * 1024;

/**
 * Objects stored in the `media` table (bytea). For hosts without a persistent disk (Render free).
 * Reads use `substring(bytes from x for y)` so a range request never loads the whole file.
 */
export function postgresStorage(db: Db): Storage {
  const slice = async (key: string, from: number, len: number) => {
    const [row] = await db
      .select({ chunk: sql<Uint8Array>`substring(${media.bytes} from ${from} for ${len})`.mapWith((v) => Buffer.from(v as Uint8Array)) })
      .from(media)
      .where(eq(media.key, key));
    return row ? row.chunk : null;
  };
  return {
    async save(key, sourcePath) {
      assertSafe(key);
      const bytes = await readFile(sourcePath);
      await db
        .insert(media)
        .values({ key, contentType: contentTypeFor(key), bytes, size: bytes.length })
        .onConflictDoUpdate({ target: media.key, set: { contentType: contentTypeFor(key), bytes, size: bytes.length } });
    },
    async remove(key) {
      assertSafe(key);
      await db.delete(media).where(eq(media.key, key));
    },
    async size(key) {
      if (!isSafeKey(key)) return null;
      const [row] = await db.select({ size: media.size }).from(media).where(eq(media.key, key));
      return row ? row.size : null;
    },
    read(key, range) {
      assertSafe(key);
      return Readable.from(
        (async function* () {
          let pos = range?.start ?? 0;
          const last = range?.end ?? Number.POSITIVE_INFINITY; // inclusive
          while (pos <= last) {
            const chunk = await slice(key, pos + 1, Math.min(CHUNK, last - pos + 1)); // SQL offsets are 1-based
            if (!chunk || chunk.length === 0) return;
            yield chunk;
            pos += chunk.length;
          }
        })(),
        { objectMode: false },
      );
    },
  };
}

/** Storage chosen by STORAGE_DRIVER (`disk` uses STORAGE_DIR). */
export function createStorage(config: Pick<Config, "storageDriver" | "storageDir">, db: Db): Storage {
  return config.storageDriver === "postgres" ? postgresStorage(db) : localStorage(config.storageDir);
}
