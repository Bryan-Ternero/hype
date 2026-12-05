ALTER TABLE "podcasts" ADD COLUMN "spotify_id" text;--> statement-breakpoint
ALTER TABLE "podcasts" ADD CONSTRAINT "podcasts_spotify_id_unique" UNIQUE("spotify_id");