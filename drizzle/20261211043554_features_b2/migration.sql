CREATE TYPE "upasona_slot" AS ENUM('morning', 'evening');--> statement-breakpoint
CREATE TYPE "pranayam_warning" AS ENUM('normal', 'caution', 'strong');--> statement-breakpoint
CREATE TYPE "ashtanga_limb" AS ENUM('yama', 'niyama', 'asana', 'pranayama', 'pratyahara', 'dharana', 'dhyana', 'samadhi');--> statement-breakpoint
CREATE TABLE "upasona_benefit_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"title" jsonb NOT NULL,
	"quote" jsonb NOT NULL,
	"body" jsonb,
	"reference" text,
	"image_key" text,
	"weight" integer DEFAULT 1 NOT NULL,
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
CREATE TABLE "upasona_logs" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"slot" "upasona_slot" NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"session_id" uuid,
	"completed_at" timestamp with time zone,
	"duration_seconds" integer DEFAULT 0 NOT NULL,
	"auto" boolean DEFAULT false NOT NULL,
	"late" boolean DEFAULT false NOT NULL,
	"client_updated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "upasona_nudge_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"kind" text NOT NULL,
	"slot" "upasona_slot",
	"title" jsonb NOT NULL,
	"body" jsonb NOT NULL,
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
CREATE TABLE "upasona_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"region_id" uuid NOT NULL,
	"date" date NOT NULL,
	"slot" "upasona_slot" NOT NULL,
	"time" time NOT NULL,
	"session_id" uuid,
	"window_minutes" integer DEFAULT 60 NOT NULL,
	"note" jsonb,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "upasona_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"slot" "upasona_slot",
	"title" jsonb NOT NULL,
	"lyrics" jsonb NOT NULL,
	"transliteration" jsonb,
	"meaning" jsonb,
	"audio_key" text,
	"duration_seconds" integer DEFAULT 900 NOT NULL,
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
CREATE TABLE "upasona_user_settings" (
	"user_id" uuid PRIMARY KEY,
	"morning" jsonb DEFAULT '{"enabled":true,"offsetMinutes":0,"window":null,"sound":"conch","preReminder":true}' NOT NULL,
	"evening" jsonb DEFAULT '{"enabled":true,"offsetMinutes":0,"window":null,"sound":"conch","preReminder":true}' NOT NULL,
	"snooze_minutes" integer DEFAULT 5 NOT NULL,
	"missed_nudge" boolean DEFAULT true NOT NULL,
	"client_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pranayam_acknowledgements" (
	"user_id" uuid,
	"subject" text,
	"acknowledged_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pranayam_acknowledgements_pkey" PRIMARY KEY("user_id","subject")
);
--> statement-breakpoint
CREATE TABLE "pranayam_logs" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"type_id" uuid,
	"type_slug" text NOT NULL,
	"level" text NOT NULL,
	"rounds" integer DEFAULT 0 NOT NULL,
	"duration_seconds" integer NOT NULL,
	"date" date NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"note_encrypted" text,
	"client_updated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pranayam_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"summary" jsonb,
	"instructions" jsonb NOT NULL,
	"benefits" jsonb,
	"safety_notes" jsonb,
	"contraindications" jsonb,
	"warning_level" "pranayam_warning" DEFAULT 'normal'::"pranayam_warning" NOT NULL,
	"technique" text DEFAULT 'ratio' NOT NULL,
	"levels" jsonb NOT NULL,
	"voice_cues" jsonb,
	"video_key" text,
	"audio_key" text,
	"image_key" text,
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
CREATE TABLE "ashtanga_days" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"yama" text[] DEFAULT '{}'::text[] NOT NULL,
	"niyama" text[] DEFAULT '{}'::text[] NOT NULL,
	"asana_minutes" integer DEFAULT 0 NOT NULL,
	"pratyahara_seconds" integer DEFAULT 0 NOT NULL,
	"dharana_seconds" integer DEFAULT 0 NOT NULL,
	"dhyana_seconds" integer DEFAULT 0 NOT NULL,
	"samadhi_reflected" boolean DEFAULT false NOT NULL,
	"client_updated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ashtanga_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"limb" "ashtanga_limb" NOT NULL,
	"key" text NOT NULL,
	"name" jsonb NOT NULL,
	"description" jsonb,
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
CREATE TABLE "ashtanga_limbs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"limb" "ashtanga_limb" NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"sanskrit" text,
	"summary" jsonb,
	"description" jsonb NOT NULL,
	"image_key" text,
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
CREATE TABLE "ashtanga_prompts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"limb" "ashtanga_limb" DEFAULT 'samadhi'::"ashtanga_limb" NOT NULL,
	"text" jsonb NOT NULL,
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
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"limb" "ashtanga_limb",
	"prompt_id" uuid,
	"title_encrypted" text,
	"body_encrypted" text NOT NULL,
	"mood" text,
	"client_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "upasona_logs_user_date_slot" ON "upasona_logs" ("user_id","date","slot");--> statement-breakpoint
CREATE INDEX "upasona_logs_user_id_updated_at_index" ON "upasona_logs" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "upasona_logs_date_index" ON "upasona_logs" ("date");--> statement-breakpoint
CREATE UNIQUE INDEX "upasona_schedules_region_date_slot" ON "upasona_schedules" ("region_id","date","slot");--> statement-breakpoint
CREATE INDEX "upasona_schedules_date_index" ON "upasona_schedules" ("date");--> statement-breakpoint
CREATE INDEX "upasona_sessions_status_index" ON "upasona_sessions" ("status");--> statement-breakpoint
CREATE INDEX "pranayam_logs_user_id_date_index" ON "pranayam_logs" ("user_id","date");--> statement-breakpoint
CREATE INDEX "pranayam_logs_user_id_updated_at_index" ON "pranayam_logs" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "pranayam_types_status_sort_order_index" ON "pranayam_types" ("status","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "ashtanga_days_user_date" ON "ashtanga_days" ("user_id","date");--> statement-breakpoint
CREATE INDEX "ashtanga_days_user_id_updated_at_index" ON "ashtanga_days" ("user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ashtanga_items_limb_key" ON "ashtanga_items" ("limb","key");--> statement-breakpoint
CREATE INDEX "journal_entries_user_id_date_index" ON "journal_entries" ("user_id","date");--> statement-breakpoint
CREATE INDEX "journal_entries_user_id_updated_at_index" ON "journal_entries" ("user_id","updated_at");--> statement-breakpoint
ALTER TABLE "upasona_benefit_cards" ADD CONSTRAINT "upasona_benefit_cards_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_benefit_cards" ADD CONSTRAINT "upasona_benefit_cards_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_benefit_cards" ADD CONSTRAINT "upasona_benefit_cards_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_logs" ADD CONSTRAINT "upasona_logs_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "upasona_logs" ADD CONSTRAINT "upasona_logs_session_id_upasona_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "upasona_sessions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_nudge_templates" ADD CONSTRAINT "upasona_nudge_templates_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_nudge_templates" ADD CONSTRAINT "upasona_nudge_templates_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_nudge_templates" ADD CONSTRAINT "upasona_nudge_templates_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_schedules" ADD CONSTRAINT "upasona_schedules_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "upasona_schedules" ADD CONSTRAINT "upasona_schedules_session_id_upasona_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "upasona_sessions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_schedules" ADD CONSTRAINT "upasona_schedules_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_schedules" ADD CONSTRAINT "upasona_schedules_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_sessions" ADD CONSTRAINT "upasona_sessions_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_sessions" ADD CONSTRAINT "upasona_sessions_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_sessions" ADD CONSTRAINT "upasona_sessions_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "upasona_user_settings" ADD CONSTRAINT "upasona_user_settings_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pranayam_acknowledgements" ADD CONSTRAINT "pranayam_acknowledgements_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pranayam_logs" ADD CONSTRAINT "pranayam_logs_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pranayam_logs" ADD CONSTRAINT "pranayam_logs_type_id_pranayam_types_id_fkey" FOREIGN KEY ("type_id") REFERENCES "pranayam_types"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pranayam_types" ADD CONSTRAINT "pranayam_types_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pranayam_types" ADD CONSTRAINT "pranayam_types_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pranayam_types" ADD CONSTRAINT "pranayam_types_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ashtanga_days" ADD CONSTRAINT "ashtanga_days_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ashtanga_items" ADD CONSTRAINT "ashtanga_items_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ashtanga_items" ADD CONSTRAINT "ashtanga_items_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ashtanga_items" ADD CONSTRAINT "ashtanga_items_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ashtanga_limbs" ADD CONSTRAINT "ashtanga_limbs_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ashtanga_limbs" ADD CONSTRAINT "ashtanga_limbs_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ashtanga_limbs" ADD CONSTRAINT "ashtanga_limbs_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ashtanga_prompts" ADD CONSTRAINT "ashtanga_prompts_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ashtanga_prompts" ADD CONSTRAINT "ashtanga_prompts_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ashtanga_prompts" ADD CONSTRAINT "ashtanga_prompts_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_prompt_id_ashtanga_prompts_id_fkey" FOREIGN KEY ("prompt_id") REFERENCES "ashtanga_prompts"("id") ON DELETE SET NULL;