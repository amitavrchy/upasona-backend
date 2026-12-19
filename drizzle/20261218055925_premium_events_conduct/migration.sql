CREATE TABLE "conduct_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"key" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"group_name" jsonb,
	"description" jsonb,
	"icon" text,
	"time_of_day" text DEFAULT 'any' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conduct_logs" (
	"user_id" uuid,
	"date" date,
	"done" text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conduct_logs_pkey" PRIMARY KEY("user_id","date")
);
--> statement-breakpoint
CREATE TABLE "event_invites" (
	"event_id" uuid,
	"user_id" uuid,
	"status" text DEFAULT 'invited' NOT NULL,
	"invited_by" uuid,
	"contribution_amount" bigint,
	"contribution_status" text DEFAULT 'none' NOT NULL,
	"paid_amount" bigint,
	"method" text,
	"transaction_id" text,
	"payer_account" text,
	"paid_on" date,
	"submitted_at" timestamp with time zone,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_invites_pkey" PRIMARY KEY("event_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "event_updates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"event_id" uuid NOT NULL,
	"body" jsonb NOT NULL,
	"image_key" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "daily_mantras" DROP CONSTRAINT "daily_mantras_scheduled_date_key";--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD COLUMN "night_mantra_time" time DEFAULT '21:30';--> statement-breakpoint
ALTER TABLE "daily_mantras" ADD COLUMN "title" jsonb;--> statement-breakpoint
ALTER TABLE "daily_mantras" ADD COLUMN "slot" text DEFAULT 'morning' NOT NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_courses" ADD COLUMN "subject" text DEFAULT 'sanskrit' NOT NULL;--> statement-breakpoint
ALTER TABLE "pandits" ADD COLUMN "service_area" text;--> statement-breakpoint
ALTER TABLE "pandits" ADD COLUMN "requirements" jsonb;--> statement-breakpoint
ALTER TABLE "pandits" ADD COLUMN "unavailable_dates" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "recurrence" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "recurrence_until" date;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "timeline" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "invite_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "contribution_amount" bigint;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "currency" text DEFAULT 'BDT' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "contribution_note" jsonb;--> statement-breakpoint
ALTER TABLE "membership_tiers" ADD COLUMN "uniform_fee" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "source" text DEFAULT 'applied' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_mantras" ADD CONSTRAINT "daily_mantras_slot_date_unique" UNIQUE("slot","scheduled_date");--> statement-breakpoint
CREATE INDEX "conduct_logs_date_index" ON "conduct_logs" ("date");--> statement-breakpoint
CREATE INDEX "event_invites_user_id_index" ON "event_invites" ("user_id");--> statement-breakpoint
CREATE INDEX "event_invites_event_id_contribution_status_index" ON "event_invites" ("event_id","contribution_status");--> statement-breakpoint
CREATE INDEX "event_updates_event_id_created_at_index" ON "event_updates" ("event_id","created_at");--> statement-breakpoint
ALTER TABLE "conduct_logs" ADD CONSTRAINT "conduct_logs_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_invites" ADD CONSTRAINT "event_invites_event_id_community_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "community_events"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_invites" ADD CONSTRAINT "event_invites_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_invites" ADD CONSTRAINT "event_invites_invited_by_users_id_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "event_invites" ADD CONSTRAINT "event_invites_reviewed_by_users_id_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "event_updates" ADD CONSTRAINT "event_updates_event_id_community_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "community_events"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_updates" ADD CONSTRAINT "event_updates_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;