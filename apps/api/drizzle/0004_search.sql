-- Full-text search. Custom SQL: drizzle cannot express generated tsvector columns.
-- The 'simple' configuration is language-agnostic (no stemming / stop words), which suits
-- transcripts in any language.

-- Backfill: one row per segment of every transcript stored before this migration.
INSERT INTO "transcript_segments" ("episode_id", "idx", "start_sec", "end_sec", "text")
SELECT t."episode_id", (s.ord - 1)::int, (s.seg->>'start')::real, (s.seg->>'end')::real, s.seg->>'text'
FROM "transcripts" t
CROSS JOIN LATERAL jsonb_array_elements(t."segments") WITH ORDINALITY AS s(seg, ord)
WHERE s.seg->>'text' IS NOT NULL;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "tsv" tsvector GENERATED ALWAYS AS (to_tsvector('simple', "text")) STORED;--> statement-breakpoint
CREATE INDEX "transcript_segments_tsv_idx" ON "transcript_segments" USING gin ("tsv");--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "search" tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('simple', coalesce("title", '')), 'A') || setweight(to_tsvector('simple', coalesce("summary", '')), 'B')
) STORED;--> statement-breakpoint
CREATE INDEX "clips_search_idx" ON "clips" USING gin ("search");--> statement-breakpoint
-- Keyset pagination for the feed.
CREATE INDEX "clips_feed_idx" ON "clips" USING btree ("created_at" DESC, "id" DESC);
