CREATE TABLE "upasona_alarm_tones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" jsonb NOT NULL,
	"audio_key" text NOT NULL,
	"duration_seconds" integer,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" "content_status" DEFAULT 'draft'::"content_status" NOT NULL,
	"publish_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"source_id" uuid,
	"license" text DEFAULT 'unspecified' NOT NULL,
	"attribution" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "upasona_alarm_tones_status_index" ON "upasona_alarm_tones" ("status");--> statement-breakpoint
ALTER TABLE "upasona_alarm_tones" ADD CONSTRAINT "upasona_alarm_tones_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_alarm_tones" ADD CONSTRAINT "upasona_alarm_tones_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_alarm_tones" ADD CONSTRAINT "upasona_alarm_tones_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;