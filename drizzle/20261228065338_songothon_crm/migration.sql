CREATE TABLE "event_attendance" (
	"event_id" uuid,
	"date" date,
	"user_id" uuid,
	"marked_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_attendance_pkey" PRIMARY KEY("event_id","date","user_id")
);
--> statement-breakpoint
CREATE TABLE "event_sessions" (
	"event_id" uuid,
	"date" date,
	"guests" integer DEFAULT 0 NOT NULL,
	"note" text,
	"taken_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_sessions_pkey" PRIMARY KEY("event_id","date")
);
--> statement-breakpoint
CREATE TABLE "committee_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"committee_id" uuid NOT NULL,
	"membership_id" uuid,
	"role_id" uuid,
	"full_name" text NOT NULL,
	"role_name" jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "committee_members_committee_id_membership_id_unique" UNIQUE("committee_id","membership_id")
);
--> statement-breakpoint
CREATE TABLE "committees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"region_id" uuid,
	"name" jsonb NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"previous_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_remarks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"membership_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_tag_links" (
	"membership_id" uuid,
	"tag_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_tag_links_pkey" PRIMARY KEY("membership_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "member_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"color" text DEFAULT 'slate' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fund_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"kind" text NOT NULL,
	"category" text NOT NULL,
	"region_id" uuid,
	"amount" bigint NOT NULL,
	"currency" text DEFAULT 'BDT' NOT NULL,
	"occurred_on" date NOT NULL,
	"description" text NOT NULL,
	"party" text,
	"method" text,
	"reference" text,
	"event_id" uuid,
	"campaign_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "scope_region_id" uuid;--> statement-breakpoint
ALTER TABLE "donation_campaigns" ADD COLUMN "region_id" uuid;--> statement-breakpoint
ALTER TABLE "donation_campaigns" ADD COLUMN "event_id" uuid;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "region_id" uuid;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "recorded_by" uuid;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "budget_amount" bigint;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "region_id" uuid;--> statement-breakpoint
CREATE INDEX "donations_region_id_paid_at_index" ON "donations" ("region_id","paid_at");--> statement-breakpoint
CREATE INDEX "event_attendance_user_id_date_index" ON "event_attendance" ("user_id","date");--> statement-breakpoint
CREATE INDEX "event_sessions_date_index" ON "event_sessions" ("date");--> statement-breakpoint
CREATE INDEX "committee_members_membership_id_index" ON "committee_members" ("membership_id");--> statement-breakpoint
CREATE INDEX "committees_region_id_starts_on_index" ON "committees" ("region_id","starts_on");--> statement-breakpoint
CREATE UNIQUE INDEX "committees_one_active" ON "committees" (coalesce("region_id"::text, 'central')) WHERE "status" = 'active';--> statement-breakpoint
CREATE INDEX "member_remarks_membership_id_created_at_index" ON "member_remarks" ("membership_id","created_at");--> statement-breakpoint
CREATE INDEX "member_tag_links_tag_id_index" ON "member_tag_links" ("tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "member_tags_name_unique" ON "member_tags" (lower("name"));--> statement-breakpoint
CREATE INDEX "memberships_region_id_status_index" ON "memberships" ("region_id","status");--> statement-breakpoint
CREATE INDEX "fund_entries_occurred_on_index" ON "fund_entries" ("occurred_on");--> statement-breakpoint
CREATE INDEX "fund_entries_region_id_occurred_on_index" ON "fund_entries" ("region_id","occurred_on");--> statement-breakpoint
CREATE INDEX "fund_entries_event_id_index" ON "fund_entries" ("event_id");--> statement-breakpoint
CREATE INDEX "fund_entries_campaign_id_index" ON "fund_entries" ("campaign_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_scope_region_id_regions_id_fkey" FOREIGN KEY ("scope_region_id") REFERENCES "regions"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "donation_campaigns" ADD CONSTRAINT "donation_campaigns_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "donation_campaigns" ADD CONSTRAINT "donation_campaigns_event_id_community_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "community_events"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_recorded_by_users_id_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_marked_by_users_id_fkey" FOREIGN KEY ("marked_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_b0iHGpZw5NZb_fkey" FOREIGN KEY ("event_id","date") REFERENCES "event_sessions"("event_id","date") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_sessions" ADD CONSTRAINT "event_sessions_event_id_community_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "community_events"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_sessions" ADD CONSTRAINT "event_sessions_taken_by_users_id_fkey" FOREIGN KEY ("taken_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "committee_members" ADD CONSTRAINT "committee_members_committee_id_committees_id_fkey" FOREIGN KEY ("committee_id") REFERENCES "committees"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "committee_members" ADD CONSTRAINT "committee_members_membership_id_memberships_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "committee_members" ADD CONSTRAINT "committee_members_role_id_member_roles_id_fkey" FOREIGN KEY ("role_id") REFERENCES "member_roles"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "committees" ADD CONSTRAINT "committees_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "member_remarks" ADD CONSTRAINT "member_remarks_membership_id_memberships_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member_remarks" ADD CONSTRAINT "member_remarks_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "member_tag_links" ADD CONSTRAINT "member_tag_links_membership_id_memberships_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member_tag_links" ADD CONSTRAINT "member_tag_links_tag_id_member_tags_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "member_tags"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "fund_entries" ADD CONSTRAINT "fund_entries_region_id_regions_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "fund_entries" ADD CONSTRAINT "fund_entries_event_id_community_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "community_events"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "fund_entries" ADD CONSTRAINT "fund_entries_campaign_id_donation_campaigns_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "donation_campaigns"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "fund_entries" ADD CONSTRAINT "fund_entries_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
UPDATE "memberships" SET "region_id" = "users"."region_id" FROM "users" WHERE "users"."id" = "memberships"."user_id" AND "users"."region_id" IS NOT NULL;
