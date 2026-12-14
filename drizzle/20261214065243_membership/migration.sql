CREATE SEQUENCE "public"."member_no_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE SEQUENCE "public"."member_receipt_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "donation_appeals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"campaign_id" uuid,
	"title" jsonb NOT NULL,
	"message" jsonb NOT NULL,
	"audience" text DEFAULT 'members' NOT NULL,
	"tier_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"suggested_amount" bigint,
	"currency" text DEFAULT 'BDT' NOT NULL,
	"deadline" timestamp with time zone,
	"status" text DEFAULT 'draft' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"recipients" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_dues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"membership_id" uuid NOT NULL,
	"period" text NOT NULL,
	"amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'due' NOT NULL,
	"payment_id" uuid,
	"paid_at" timestamp with time zone,
	"waived_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_dues_membership_id_period_unique" UNIQUE("membership_id","period")
);
--> statement-breakpoint
CREATE TABLE "member_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"membership_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"method" text NOT NULL,
	"transaction_id" text,
	"payer_account" text,
	"paid_on" date NOT NULL,
	"periods" text[] NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"note" text,
	"review_note" text,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"recorded_by" uuid,
	"receipt_no" text UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"code" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"description" jsonb,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "membership_tiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"code" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"description" jsonb,
	"monthly_fee" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'BDT' NOT NULL,
	"open_for_application" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL UNIQUE,
	"member_no" text UNIQUE,
	"tier_id" uuid NOT NULL,
	"role_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"monthly_fee" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'BDT' NOT NULL,
	"full_name" text NOT NULL,
	"phone" text,
	"address" text,
	"note" text,
	"admin_note" text,
	"status_reason" text,
	"dues_start_period" text,
	"applied_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"ended_at" timestamp with time zone,
	"last_reminder_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "upasona_user_settings" ALTER COLUMN "morning" SET DEFAULT '{"enabled":true,"offsetMinutes":0,"window":null,"sound":"conch","preReminder":true,"days":[0,1,2,3,4,5,6]}';--> statement-breakpoint
ALTER TABLE "upasona_user_settings" ALTER COLUMN "evening" SET DEFAULT '{"enabled":true,"offsetMinutes":0,"window":null,"sound":"conch","preReminder":true,"days":[0,1,2,3,4,5,6]}';--> statement-breakpoint
CREATE INDEX "donation_appeals_status_scheduled_at_index" ON "donation_appeals" ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "donation_appeals_sent_at_index" ON "donation_appeals" ("sent_at");--> statement-breakpoint
CREATE INDEX "member_dues_status_period_index" ON "member_dues" ("status","period");--> statement-breakpoint
CREATE INDEX "member_payments_membership_id_created_at_index" ON "member_payments" ("membership_id","created_at");--> statement-breakpoint
CREATE INDEX "member_payments_status_created_at_index" ON "member_payments" ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "member_payments_trx_unique" ON "member_payments" ("method",lower("transaction_id")) WHERE "transaction_id" is not null and "status" <> 'rejected';--> statement-breakpoint
CREATE INDEX "memberships_status_index" ON "memberships" ("status");--> statement-breakpoint
CREATE INDEX "memberships_tier_id_index" ON "memberships" ("tier_id");--> statement-breakpoint
CREATE INDEX "memberships_role_id_index" ON "memberships" ("role_id");--> statement-breakpoint
ALTER TABLE "donation_appeals" ADD CONSTRAINT "donation_appeals_campaign_id_donation_campaigns_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "donation_campaigns"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "member_dues" ADD CONSTRAINT "member_dues_membership_id_memberships_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member_dues" ADD CONSTRAINT "member_dues_payment_id_member_payments_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "member_payments"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "member_payments" ADD CONSTRAINT "member_payments_membership_id_memberships_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "memberships"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member_payments" ADD CONSTRAINT "member_payments_reviewed_by_users_id_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "member_payments" ADD CONSTRAINT "member_payments_recorded_by_users_id_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tier_id_membership_tiers_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "membership_tiers"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_id_member_roles_id_fkey" FOREIGN KEY ("role_id") REFERENCES "member_roles"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_approved_by_users_id_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE SET NULL;