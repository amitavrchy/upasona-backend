ALTER TABLE "donations" ADD COLUMN "method" text;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "transaction_id" text;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "payer_account" text;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "paid_on" date;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "reviewed_by" uuid;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "review_note" text;--> statement-breakpoint
ALTER TABLE "donations" ALTER COLUMN "gateway" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "donations_trx_unique" ON "donations" ("method",lower("transaction_id")) WHERE "transaction_id" is not null and "status" <> 'failed';--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_reviewed_by_users_id_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
-- No payment gateway any more: moderators and editors check the transaction IDs people send in.
-- Existing rows are kept (a Super Admin may have changed them); missing ones are added.
INSERT INTO "role_permissions" ("role", "module", "actions") VALUES
  ('moderator', 'payments', '{read,review}'),
  ('editor', 'payments', '{read,review}')
ON CONFLICT ("role", "module") DO NOTHING;
