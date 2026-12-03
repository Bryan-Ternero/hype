import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { episodes, podcasts } from "../db/schema.js";
import type { ParsedFeed } from "./rss.js";

/** Creates or refreshes a podcast and its episodes from a parsed RSS feed (idempotent by feed url / guid). */
export async function storeFeed(db: Db, feedUrl: string, feed: ParsedFeed, importedBy: string) {
  return db.transaction(async (tx) => {
    const [existing] = await tx.select({ id: podcasts.id }).from(podcasts).where(eq(podcasts.feedUrl, feedUrl)).limit(1);
    const values = {
      title: feed.title,
      description: feed.description,
      author: feed.author,
      imageUrl: feed.imageUrl,
      siteUrl: feed.siteUrl,
    };
    const [podcast] = await tx
      .insert(podcasts)
      .values({ feedUrl, importedBy, ...values })
      .onConflictDoUpdate({ target: podcasts.feedUrl, set: { ...values, refreshedAt: new Date() } })
      .returning();
    // Chunked so huge feeds stay under Postgres' 65535 bind-parameter limit.
    for (let i = 0; i < feed.episodes.length; i += 500) {
      await tx
        .insert(episodes)
        .values(feed.episodes.slice(i, i + 500).map((e) => ({ ...e, podcastId: podcast.id })))
        .onConflictDoUpdate({
          target: [episodes.podcastId, episodes.guid],
          set: {
            title: sql`excluded.title`,
            description: sql`excluded.description`,
            audioUrl: sql`excluded.audio_url`,
            durationSec: sql`excluded.duration_sec`,
            publishedAt: sql`excluded.published_at`,
          },
        });
    }
    return { podcast, created: !existing };
  });
}
