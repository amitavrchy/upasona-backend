CREATE TABLE "festival_dates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"festival_id" uuid NOT NULL,
	"region_id" uuid,
	"date" date NOT NULL,
	"end_date" date,
	"note" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "festival_dates_festival_id_region_id_date_unique" UNIQUE NULLS NOT DISTINCT("festival_id","region_id","date")
);
--> statement-breakpoint
CREATE TABLE "festival_subscriptions" (
	"user_id" uuid,
	"festival_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "festival_subscriptions_pkey" PRIMARY KEY("user_id","festival_id")
);
--> statement-breakpoint
CREATE TABLE "festivals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"description" jsonb,
	"kind" text DEFAULT 'festival' NOT NULL,
	"tradition" "tradition" DEFAULT 'general'::"tradition" NOT NULL,
	"image_key" text,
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
CREATE TABLE "panjika_days" (
	"region_id" uuid,
	"date" date,
	"sunrise" timestamp with time zone,
	"sunset" timestamp with time zone,
	"moonrise" timestamp with time zone,
	"moonset" timestamp with time zone,
	"tithi" smallint NOT NULL,
	"tithi_ends_at" timestamp with time zone,
	"tithis" jsonb DEFAULT '[]' NOT NULL,
	"nakshatra" smallint NOT NULL,
	"nakshatra_ends_at" timestamp with time zone,
	"nakshatras" jsonb DEFAULT '[]' NOT NULL,
	"rahu_kaal_start" timestamp with time zone,
	"rahu_kaal_end" timestamp with time zone,
	"special" text[] DEFAULT '{}'::text[] NOT NULL,
	"source" text DEFAULT 'computed' NOT NULL,
	"note" jsonb,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "panjika_days_pkey" PRIMARY KEY("region_id","date")
);
--> statement-breakpoint
CREATE TABLE "panjika_user_settings" (
	"user_id" uuid PRIMARY KEY,
	"festivals" text DEFAULT 'subscribed' NOT NULL,
	"ekadashi" boolean DEFAULT false NOT NULL,
	"purnima" boolean DEFAULT false NOT NULL,
	"amavasya" boolean DEFAULT false NOT NULL,
	"days_before" smallint DEFAULT 0 NOT NULL,
	"reminder_time" time DEFAULT '07:00' NOT NULL,
	"client_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audio_albums" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"title" jsonb NOT NULL,
	"description" jsonb,
	"artist" text,
	"cover_key" text,
	"tradition" "tradition" DEFAULT 'general'::"tradition" NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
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
CREATE TABLE "audio_favorites" (
	"user_id" uuid,
	"track_id" uuid,
	"client_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audio_favorites_pkey" PRIMARY KEY("user_id","track_id")
);
--> statement-breakpoint
CREATE TABLE "audio_playlists" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"track_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"client_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audio_plays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid,
	"track_id" uuid NOT NULL,
	"seconds" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audio_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"album_id" uuid,
	"slug" text NOT NULL UNIQUE,
	"title" jsonb NOT NULL,
	"artist" text,
	"audio_key" text NOT NULL,
	"duration_seconds" integer,
	"file_size" integer,
	"lyrics" jsonb,
	"transliteration" jsonb,
	"meaning" jsonb,
	"track_number" integer DEFAULT 0 NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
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
CREATE TABLE "baby_names" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"latin" text NOT NULL,
	"bengali" text,
	"devanagari" text,
	"gender" text NOT NULL,
	"meaning" jsonb NOT NULL,
	"origin" text DEFAULT 'sanskrit' NOT NULL,
	"nakshatras" smallint[] DEFAULT '{}'::smallint[] NOT NULL,
	"rashis" smallint[] DEFAULT '{}'::smallint[] NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"popularity" integer DEFAULT 0 NOT NULL,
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
CREATE TABLE "name_favorites" (
	"user_id" uuid,
	"name_id" uuid,
	"client_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "name_favorites_pkey" PRIMARY KEY("user_id","name_id")
);
--> statement-breakpoint
CREATE TABLE "name_shares" (
	"token" text PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"title" text,
	"name_ids" uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kids_progress" (
	"user_id" uuid,
	"story_id" uuid,
	"last_page" smallint DEFAULT 0 NOT NULL,
	"completed" boolean DEFAULT false NOT NULL,
	"quiz_score" smallint,
	"quiz_total" smallint,
	"completed_at" timestamp with time zone,
	"client_updated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kids_progress_pkey" PRIMARY KEY("user_id","story_id")
);
--> statement-breakpoint
CREATE TABLE "kids_settings" (
	"user_id" uuid PRIMARY KEY,
	"pin_hash" text,
	"child_age" smallint,
	"daily_limit_minutes" smallint,
	"failed_attempts" smallint DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kids_stories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"title" jsonb NOT NULL,
	"summary" jsonb,
	"pages" jsonb NOT NULL,
	"cover_key" text,
	"audio" jsonb DEFAULT '{}' NOT NULL,
	"moral" jsonb NOT NULL,
	"quiz" jsonb DEFAULT '[]' NOT NULL,
	"age_min" smallint DEFAULT 3 NOT NULL,
	"age_max" smallint DEFAULT 12 NOT NULL,
	"reading_minutes" smallint,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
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
CREATE INDEX "festival_dates_date_index" ON "festival_dates" ("date");--> statement-breakpoint
CREATE INDEX "audio_favorites_user_id_updated_at_index" ON "audio_favorites" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "audio_playlists_user_id_updated_at_index" ON "audio_playlists" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "audio_plays_track_id_created_at_index" ON "audio_plays" ("track_id","created_at");--> statement-breakpoint
CREATE INDEX "audio_plays_user_id_created_at_index" ON "audio_plays" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "audio_tracks_album_id_track_number_index" ON "audio_tracks" ("album_id","track_number");--> statement-breakpoint
CREATE INDEX "audio_tracks_title_trgm" ON "audio_tracks" USING gin (("title"::text) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "baby_names_latin_idx" ON "baby_names" (lower("latin"),"id");--> statement-breakpoint
CREATE INDEX "baby_names_gender_index" ON "baby_names" ("gender");--> statement-breakpoint
CREATE INDEX "baby_names_nakshatras_index" ON "baby_names" USING gin ("nakshatras");--> statement-breakpoint
CREATE INDEX "baby_names_rashis_index" ON "baby_names" USING gin ("rashis");--> statement-breakpoint
CREATE INDEX "name_favorites_user_id_updated_at_index" ON "name_favorites" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "kids_progress_user_id_updated_at_index" ON "kids_progress" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "kids_stories_age_min_age_max_index" ON "kids_stories" ("age_min","age_max");--> statement-breakpoint
ALTER TABLE "festival_dates" ADD CONSTRAINT "festival_dates_festival_id_festivals_id_fkey" FOREIGN KEY ("festival_id") REFERENCES "festivals"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "festival_dates" ADD CONSTRAINT "festival_dates_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "festival_subscriptions" ADD CONSTRAINT "festival_subscriptions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "festival_subscriptions" ADD CONSTRAINT "festival_subscriptions_festival_id_festivals_id_fkey" FOREIGN KEY ("festival_id") REFERENCES "festivals"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "festivals" ADD CONSTRAINT "festivals_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "festivals" ADD CONSTRAINT "festivals_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "festivals" ADD CONSTRAINT "festivals_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "panjika_days" ADD CONSTRAINT "panjika_days_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "panjika_days" ADD CONSTRAINT "panjika_days_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "panjika_user_settings" ADD CONSTRAINT "panjika_user_settings_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "audio_albums" ADD CONSTRAINT "audio_albums_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "audio_albums" ADD CONSTRAINT "audio_albums_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "audio_albums" ADD CONSTRAINT "audio_albums_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "audio_favorites" ADD CONSTRAINT "audio_favorites_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "audio_favorites" ADD CONSTRAINT "audio_favorites_track_id_audio_tracks_id_fkey" FOREIGN KEY ("track_id") REFERENCES "audio_tracks"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "audio_playlists" ADD CONSTRAINT "audio_playlists_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "audio_plays" ADD CONSTRAINT "audio_plays_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "audio_plays" ADD CONSTRAINT "audio_plays_track_id_audio_tracks_id_fkey" FOREIGN KEY ("track_id") REFERENCES "audio_tracks"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "audio_tracks" ADD CONSTRAINT "audio_tracks_album_id_audio_albums_id_fkey" FOREIGN KEY ("album_id") REFERENCES "audio_albums"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "audio_tracks" ADD CONSTRAINT "audio_tracks_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "audio_tracks" ADD CONSTRAINT "audio_tracks_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "audio_tracks" ADD CONSTRAINT "audio_tracks_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "baby_names" ADD CONSTRAINT "baby_names_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "baby_names" ADD CONSTRAINT "baby_names_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "baby_names" ADD CONSTRAINT "baby_names_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "name_favorites" ADD CONSTRAINT "name_favorites_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "name_favorites" ADD CONSTRAINT "name_favorites_name_id_baby_names_id_fkey" FOREIGN KEY ("name_id") REFERENCES "baby_names"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "name_shares" ADD CONSTRAINT "name_shares_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "kids_progress" ADD CONSTRAINT "kids_progress_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "kids_progress" ADD CONSTRAINT "kids_progress_story_id_kids_stories_id_fkey" FOREIGN KEY ("story_id") REFERENCES "kids_stories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "kids_settings" ADD CONSTRAINT "kids_settings_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "kids_stories" ADD CONSTRAINT "kids_stories_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "kids_stories" ADD CONSTRAINT "kids_stories_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "kids_stories" ADD CONSTRAINT "kids_stories_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;