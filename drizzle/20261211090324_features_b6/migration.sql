CREATE SEQUENCE "public"."donation_receipt_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "moderation_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"pattern" text NOT NULL,
	"kind" text DEFAULT 'keyword' NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"action" text DEFAULT 'review' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "temple_favorites" (
	"user_id" uuid,
	"temple_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "temple_favorites_pkey" PRIMARY KEY("user_id","temple_id")
);
--> statement-breakpoint
CREATE TABLE "temple_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"temple_id" uuid,
	"data" jsonb NOT NULL,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"review_note" text,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "temples" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"description" jsonb,
	"tradition" "tradition" DEFAULT 'general'::"tradition" NOT NULL,
	"address" text NOT NULL,
	"city" text,
	"country" text NOT NULL,
	"region_id" uuid,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"arati_times" jsonb DEFAULT '[]' NOT NULL,
	"opening_hours" jsonb,
	"phone" text,
	"email" text,
	"website" text,
	"cover_key" text,
	"photo_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"verified_at" timestamp with time zone,
	"submitted_by" uuid,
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
CREATE TABLE "pandit_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"pandit_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"service_key" text NOT NULL,
	"service_name" jsonb NOT NULL,
	"date" date NOT NULL,
	"start_time" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"mode" text DEFAULT 'in_person' NOT NULL,
	"address" text,
	"notes" text,
	"contact_phone" text,
	"status" text DEFAULT 'requested' NOT NULL,
	"decline_reason" text,
	"cancelled_by" text,
	"responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pandit_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"booking_id" uuid NOT NULL UNIQUE,
	"pandit_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"rating" smallint NOT NULL,
	"comment" text,
	"status" text DEFAULT 'visible' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pandits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"bio" jsonb,
	"photo_key" text,
	"user_id" uuid,
	"tradition" "tradition" DEFAULT 'general'::"tradition" NOT NULL,
	"languages" text[] DEFAULT '{}'::text[] NOT NULL,
	"services" jsonb DEFAULT '[]' NOT NULL,
	"city" text,
	"country" text NOT NULL,
	"region_id" uuid,
	"latitude" double precision,
	"longitude" double precision,
	"service_radius_km" integer DEFAULT 25 NOT NULL,
	"timezone" text DEFAULT 'Asia/Dhaka' NOT NULL,
	"weekly_hours" jsonb DEFAULT '[]' NOT NULL,
	"accepting_bookings" boolean DEFAULT true NOT NULL,
	"phone" text,
	"email" text,
	"verified" boolean DEFAULT false NOT NULL,
	"rating_avg" real DEFAULT 0 NOT NULL,
	"rating_count" integer DEFAULT 0 NOT NULL,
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
CREATE TABLE "donation_campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"title" jsonb NOT NULL,
	"description" jsonb,
	"temple_id" uuid,
	"beneficiary" text NOT NULL,
	"registration_info" text,
	"currency" text DEFAULT 'BDT' NOT NULL,
	"accepted_currencies" text[] DEFAULT '{BDT}'::text[] NOT NULL,
	"goal_amount" bigint,
	"preset_amounts" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"cover_key" text,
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
CREATE TABLE "donation_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"gateway" text NOT NULL,
	"event_id" text NOT NULL,
	"donation_id" uuid,
	"type" text NOT NULL,
	"outcome" text NOT NULL,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "donation_events_gateway_event_id_unique" UNIQUE("gateway","event_id")
);
--> statement-breakpoint
CREATE TABLE "donations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"campaign_id" uuid NOT NULL,
	"user_id" uuid,
	"amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"gateway" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"gateway_ref" text,
	"gateway_payment_id" text,
	"checkout_url" text,
	"idempotency_key" text,
	"receipt_no" text UNIQUE,
	"donor_name" text,
	"donor_email" text,
	"donor_phone" text,
	"anonymous" boolean DEFAULT false NOT NULL,
	"message" text,
	"failure_reason" text,
	"paid_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "donations_gateway_gateway_ref_unique" UNIQUE("gateway","gateway_ref"),
	CONSTRAINT "donations_user_id_idempotency_key_unique" UNIQUE("user_id","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "community_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"title" jsonb NOT NULL,
	"description" jsonb,
	"kind" text DEFAULT 'satsang' NOT NULL,
	"temple_id" uuid,
	"region_id" uuid,
	"organizer" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"timezone" text DEFAULT 'Asia/Dhaka' NOT NULL,
	"venue" text,
	"address" text,
	"latitude" double precision,
	"longitude" double precision,
	"online_url" text,
	"capacity" integer,
	"cover_key" text,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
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
CREATE TABLE "event_rsvps" (
	"event_id" uuid,
	"user_id" uuid,
	"status" text NOT NULL,
	"guests" smallint DEFAULT 0 NOT NULL,
	"reminder_minutes" integer DEFAULT 120,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_rsvps_pkey" PRIMARY KEY("event_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "forum_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'visible' NOT NULL,
	"moderation_reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"content_hash" text NOT NULL,
	"score" integer DEFAULT 0 NOT NULL,
	"report_count" integer DEFAULT 0 NOT NULL,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forum_bans" (
	"user_id" uuid PRIMARY KEY,
	"until" timestamp with time zone,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forum_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"description" jsonb,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forum_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"category_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"locale" text DEFAULT 'bn' NOT NULL,
	"status" text DEFAULT 'visible' NOT NULL,
	"moderation_reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"content_hash" text NOT NULL,
	"answer_count" integer DEFAULT 0 NOT NULL,
	"score" integer DEFAULT 0 NOT NULL,
	"report_count" integer DEFAULT 0 NOT NULL,
	"accepted_answer_id" uuid,
	"pinned" boolean DEFAULT false NOT NULL,
	"locked_at" timestamp with time zone,
	"edited_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forum_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"reporter_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forum_reports_reporter_id_target_type_target_id_unique" UNIQUE("reporter_id","target_type","target_id")
);
--> statement-breakpoint
CREATE TABLE "forum_votes" (
	"user_id" uuid,
	"target_type" text,
	"target_id" uuid,
	"value" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forum_votes_pkey" PRIMARY KEY("user_id","target_type","target_id")
);
--> statement-breakpoint
CREATE TABLE "analytics_daily" (
	"date" date PRIMARY KEY,
	"dau" integer NOT NULL,
	"wau" integer NOT NULL,
	"mau" integer NOT NULL,
	"new_users" integer NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analytics_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"actor" text NOT NULL,
	"platform" text,
	"app_version" text,
	"locale" text,
	"props" jsonb DEFAULT '{}' NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "temple_submissions_status_created_at_index" ON "temple_submissions" ("status","created_at");--> statement-breakpoint
CREATE INDEX "temple_submissions_user_id_index" ON "temple_submissions" ("user_id");--> statement-breakpoint
CREATE INDEX "temples_geo_idx" ON "temples" USING gist (ll_to_earth("latitude", "longitude"));--> statement-breakpoint
CREATE INDEX "temples_country_city_index" ON "temples" ("country","city");--> statement-breakpoint
CREATE INDEX "pandit_bookings_pandit_id_starts_at_index" ON "pandit_bookings" ("pandit_id","starts_at");--> statement-breakpoint
CREATE INDEX "pandit_bookings_user_id_created_at_index" ON "pandit_bookings" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "pandit_bookings_status_starts_at_index" ON "pandit_bookings" ("status","starts_at");--> statement-breakpoint
CREATE INDEX "pandit_reviews_pandit_id_created_at_index" ON "pandit_reviews" ("pandit_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pandits_user_unique" ON "pandits" ("user_id");--> statement-breakpoint
CREATE INDEX "pandits_country_city_index" ON "pandits" ("country","city");--> statement-breakpoint
CREATE INDEX "donation_events_donation_id_index" ON "donation_events" ("donation_id");--> statement-breakpoint
CREATE INDEX "donations_campaign_id_status_index" ON "donations" ("campaign_id","status");--> statement-breakpoint
CREATE INDEX "donations_user_id_created_at_index" ON "donations" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "donations_status_created_at_index" ON "donations" ("status","created_at");--> statement-breakpoint
CREATE INDEX "community_events_starts_at_index" ON "community_events" ("starts_at");--> statement-breakpoint
CREATE INDEX "community_events_temple_id_index" ON "community_events" ("temple_id");--> statement-breakpoint
CREATE INDEX "event_rsvps_user_id_index" ON "event_rsvps" ("user_id");--> statement-breakpoint
CREATE INDEX "event_rsvps_event_id_status_created_at_index" ON "event_rsvps" ("event_id","status","created_at");--> statement-breakpoint
CREATE INDEX "forum_answers_post_id_created_at_index" ON "forum_answers" ("post_id","created_at");--> statement-breakpoint
CREATE INDEX "forum_answers_status_created_at_index" ON "forum_answers" ("status","created_at");--> statement-breakpoint
CREATE INDEX "forum_answers_user_id_created_at_index" ON "forum_answers" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "forum_posts_category_id_status_last_activity_at_index" ON "forum_posts" ("category_id","status","last_activity_at");--> statement-breakpoint
CREATE INDEX "forum_posts_status_created_at_index" ON "forum_posts" ("status","created_at");--> statement-breakpoint
CREATE INDEX "forum_posts_user_id_created_at_index" ON "forum_posts" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "forum_posts_title_trgm" ON "forum_posts" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "forum_reports_status_created_at_index" ON "forum_reports" ("status","created_at");--> statement-breakpoint
CREATE INDEX "forum_reports_target_type_target_id_index" ON "forum_reports" ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "forum_votes_target_type_target_id_index" ON "forum_votes" ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "analytics_events_name_occurred_at_index" ON "analytics_events" ("name","occurred_at");--> statement-breakpoint
CREATE INDEX "analytics_events_occurred_at_index" ON "analytics_events" ("occurred_at");--> statement-breakpoint
ALTER TABLE "moderation_terms" ADD CONSTRAINT "moderation_terms_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "moderation_terms" ADD CONSTRAINT "moderation_terms_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "temple_favorites" ADD CONSTRAINT "temple_favorites_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "temple_favorites" ADD CONSTRAINT "temple_favorites_temple_id_temples_id_fkey" FOREIGN KEY ("temple_id") REFERENCES "temples"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "temple_submissions" ADD CONSTRAINT "temple_submissions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "temple_submissions" ADD CONSTRAINT "temple_submissions_temple_id_temples_id_fkey" FOREIGN KEY ("temple_id") REFERENCES "temples"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "temple_submissions" ADD CONSTRAINT "temple_submissions_reviewed_by_users_id_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "temples" ADD CONSTRAINT "temples_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "temples" ADD CONSTRAINT "temples_submitted_by_users_id_fkey" FOREIGN KEY ("submitted_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "temples" ADD CONSTRAINT "temples_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "temples" ADD CONSTRAINT "temples_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "temples" ADD CONSTRAINT "temples_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pandit_bookings" ADD CONSTRAINT "pandit_bookings_pandit_id_pandits_id_fkey" FOREIGN KEY ("pandit_id") REFERENCES "pandits"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pandit_bookings" ADD CONSTRAINT "pandit_bookings_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pandit_reviews" ADD CONSTRAINT "pandit_reviews_booking_id_pandit_bookings_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "pandit_bookings"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pandit_reviews" ADD CONSTRAINT "pandit_reviews_pandit_id_pandits_id_fkey" FOREIGN KEY ("pandit_id") REFERENCES "pandits"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pandit_reviews" ADD CONSTRAINT "pandit_reviews_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "pandits" ADD CONSTRAINT "pandits_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pandits" ADD CONSTRAINT "pandits_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pandits" ADD CONSTRAINT "pandits_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pandits" ADD CONSTRAINT "pandits_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pandits" ADD CONSTRAINT "pandits_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "donation_campaigns" ADD CONSTRAINT "donation_campaigns_temple_id_temples_id_fkey" FOREIGN KEY ("temple_id") REFERENCES "temples"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "donation_campaigns" ADD CONSTRAINT "donation_campaigns_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "donation_campaigns" ADD CONSTRAINT "donation_campaigns_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "donation_campaigns" ADD CONSTRAINT "donation_campaigns_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "donation_events" ADD CONSTRAINT "donation_events_donation_id_donations_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "donations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_campaign_id_donation_campaigns_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "donation_campaigns"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_temple_id_temples_id_fkey" FOREIGN KEY ("temple_id") REFERENCES "temples"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "event_rsvps" ADD CONSTRAINT "event_rsvps_event_id_community_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "community_events"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_rsvps" ADD CONSTRAINT "event_rsvps_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "forum_answers" ADD CONSTRAINT "forum_answers_post_id_forum_posts_id_fkey" FOREIGN KEY ("post_id") REFERENCES "forum_posts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "forum_answers" ADD CONSTRAINT "forum_answers_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "forum_bans" ADD CONSTRAINT "forum_bans_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "forum_bans" ADD CONSTRAINT "forum_bans_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "forum_categories" ADD CONSTRAINT "forum_categories_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "forum_categories" ADD CONSTRAINT "forum_categories_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_category_id_forum_categories_id_fkey" FOREIGN KEY ("category_id") REFERENCES "forum_categories"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "forum_posts" ADD CONSTRAINT "forum_posts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "forum_reports" ADD CONSTRAINT "forum_reports_reporter_id_users_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "forum_reports" ADD CONSTRAINT "forum_reports_resolved_by_users_id_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "forum_votes" ADD CONSTRAINT "forum_votes_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;