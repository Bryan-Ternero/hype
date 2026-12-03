ALTER TABLE "episodes" ADD COLUMN "source" text DEFAULT 'rss' NOT NULL;--> statement-breakpoint
ALTER TABLE "podcasts" ADD COLUMN "source" text DEFAULT 'rss' NOT NULL;