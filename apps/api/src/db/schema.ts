import { customType, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  // Nullable: accounts created through the removed Google login may have no password (they get the generic 401).
  passwordHash: text("password_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const podcasts = pgTable("podcasts", {
  id: uuid("id").primaryKey().defaultRandom(),
  feedUrl: text("feed_url").notNull().unique(),
  title: text("title").notNull(),
  description: text("description"),
  author: text("author"),
  imageUrl: text("image_url"),
  siteUrl: text("site_url"),
  /** Spotify show id this podcast was resolved from (cache for repeat pastes). */
  spotifyId: text("spotify_id").unique(),
  source: text("source", { enum: ["rss", "youtube"] }).notNull().default("rss"),
  importedBy: uuid("imported_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  refreshedAt: timestamp("refreshed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const episodes = pgTable(
  "episodes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    podcastId: uuid("podcast_id")
      .notNull()
      .references(() => podcasts.id, { onDelete: "cascade" }),
    guid: text("guid").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    audioUrl: text("audio_url").notNull(),
    durationSec: integer("duration_sec"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    source: text("source", { enum: ["rss", "youtube"] }).notNull().default("rss"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("episodes_podcast_guid_idx").on(t.podcastId, t.guid),
    index("episodes_podcast_published_idx").on(t.podcastId, t.publishedAt),
  ],
);

export type JobStatus = "queued" | "running" | "done" | "failed";

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    // Natural key so the same work is never enqueued twice, e.g. "transcribe:<episodeId>".
    key: text("key").notNull().unique(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<JobStatus>().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastError: text("last_error"),
    progress: text("progress"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("jobs_claim_idx").on(t.status, t.runAt)],
);

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export const transcripts = pgTable("transcripts", {
  episodeId: uuid("episode_id")
    .primaryKey()
    .references(() => episodes.id, { onDelete: "cascade" }),
  language: text("language"),
  text: text("text").notNull(),
  segments: jsonb("segments").$type<TranscriptSegment[]>().notNull(),
  model: text("model").notNull(),
  audioSeconds: real("audio_seconds"),
  processingMs: integer("processing_ms"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const clips = pgTable(
  "clips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    episodeId: uuid("episode_id")
      .notNull()
      .references(() => episodes.id, { onDelete: "cascade" }),
    startSec: real("start_sec").notNull(),
    endSec: real("end_sec").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    topics: text("topics").array().notNull(),
    score: real("score").notNull(),
    // Storage key of the cut MP3 (a generated name, never user input).
    audioKey: text("audio_key").notNull(),
    // Transcript segments rebased to clip time (0 = start of the clip).
    captions: jsonb("captions").$type<TranscriptSegment[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("clips_episode_start_idx").on(t.episodeId, t.startSec)],
);

const userClip = (name: string) =>
  pgTable(
    name,
    {
      userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
      clipId: uuid("clip_id").notNull().references(() => clips.id, { onDelete: "cascade" }),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [primaryKey({ columns: [t.userId, t.clipId] }), index(name + "_clip_idx").on(t.clipId)],
  );

export const likes = userClip("likes");
export const saves = userClip("saves");

export const follows = pgTable(
  "follows",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    podcastId: uuid("podcast_id").notNull().references(() => podcasts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.podcastId] }), index("follows_podcast_idx").on(t.podcastId)],
);

/**
 * One row per transcript segment, so full-text search can point at the exact second.
 * The generated `tsv` column and its GIN index are added in the custom "search" migration.
 */
export const transcriptSegments = pgTable(
  "transcript_segments",
  {
    episodeId: uuid("episode_id").notNull().references(() => episodes.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    startSec: real("start_sec").notNull(),
    endSec: real("end_sec").notNull(),
    text: text("text").notNull(),
  },
  (t) => [primaryKey({ columns: [t.episodeId, t.idx] })],
);

const bytea = customType<{ data: Buffer; driverData: Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => Buffer.from(v),
});

/** Clip audio when STORAGE_DRIVER=postgres. `key` is a generated `<uuid>.mp3` name. */
export const media = pgTable("media", {
  key: text("key").primaryKey(),
  contentType: text("content_type").notNull(),
  bytes: bytea("bytes").notNull(),
  size: integer("size").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type DubLanguage = "es" | "en";

/** A clip dubbed into the other language: translated text plus synthetic-voice audio. Status lives in the jobs table (`dub:<clipId>:<lang>`). */
export const clipDubs = pgTable(
  "clip_dubs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clipId: uuid("clip_id").notNull().references(() => clips.id, { onDelete: "cascade" }),
    language: text("language").$type<DubLanguage>().notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    // Translated segments timed to the dubbed audio (0 = start of the clip).
    captions: jsonb("captions").$type<TranscriptSegment[]>().notNull(),
    audioKey: text("audio_key").notNull(),
    voice: text("voice").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("clip_dubs_clip_language_idx").on(t.clipId, t.language)],
);
