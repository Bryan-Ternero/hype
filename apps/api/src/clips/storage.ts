import { createReadStream } from "node:fs";
import { copyFile, mkdir, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Readable } from "node:stream";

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
