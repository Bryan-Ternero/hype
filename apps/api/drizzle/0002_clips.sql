CREATE TABLE "clips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"episode_id" uuid NOT NULL,
	"start_sec" real NOT NULL,
	"end_sec" real NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"topics" text[] NOT NULL,
	"score" real NOT NULL,
	"audio_key" text NOT NULL,
	"captions" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "clips_episode_start_idx" ON "clips" USING btree ("episode_id","start_sec");