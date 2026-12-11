CREATE TABLE "chat_blocklist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"pattern" text NOT NULL,
	"kind" text DEFAULT 'keyword' NOT NULL,
	"reason" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"document_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"text" text NOT NULL,
	"page" integer,
	"tradition" "tradition" DEFAULT 'general'::"tradition" NOT NULL,
	"embedding" vector(1024) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"kind" text NOT NULL,
	"site_id" uuid,
	"library_book_id" uuid UNIQUE,
	"media_key" text,
	"url" text UNIQUE,
	"title" text NOT NULL,
	"tradition" "tradition" DEFAULT 'general'::"tradition" NOT NULL,
	"source_id" uuid,
	"license" text NOT NULL,
	"attribution" text,
	"content_hash" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"fetched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"conversation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"question" text NOT NULL,
	"answer" text DEFAULT '' NOT NULL,
	"status" text NOT NULL,
	"citations" jsonb DEFAULT '[]' NOT NULL,
	"locale" text DEFAULT 'bn' NOT NULL,
	"traditions" text[] DEFAULT '{}'::text[] NOT NULL,
	"top_score" real,
	"model" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"latency_ms" integer,
	"blocked_reason" text,
	"feedback" smallint,
	"feedback_note" text,
	"flagged" boolean DEFAULT false NOT NULL,
	"flag_reason" text,
	"review_status" text,
	"review_note" text,
	"reviewed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_sites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"base_url" text NOT NULL UNIQUE,
	"allowed_paths" text[] DEFAULT '{}'::text[] NOT NULL,
	"tradition" "tradition" DEFAULT 'general'::"tradition" NOT NULL,
	"source_id" uuid,
	"license" text NOT NULL,
	"attribution" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"max_pages" integer DEFAULT 200 NOT NULL,
	"recrawl_days" integer DEFAULT 7 NOT NULL,
	"last_crawled_at" timestamp with time zone,
	"last_status" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "chat_chunks_embedding_hnsw" ON "chat_chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "chat_chunks_document_id_ordinal_index" ON "chat_chunks" ("document_id","ordinal");--> statement-breakpoint
CREATE INDEX "chat_conversations_user_id_updated_at_index" ON "chat_conversations" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "chat_documents_status_index" ON "chat_documents" ("status");--> statement-breakpoint
CREATE INDEX "chat_messages_conversation_id_created_at_index" ON "chat_messages" ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "chat_messages_created_at_index" ON "chat_messages" ("created_at");--> statement-breakpoint
CREATE INDEX "chat_messages_status_index" ON "chat_messages" ("status");--> statement-breakpoint
ALTER TABLE "chat_blocklist" ADD CONSTRAINT "chat_blocklist_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_blocklist" ADD CONSTRAINT "chat_blocklist_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_chunks" ADD CONSTRAINT "chat_chunks_document_id_chat_documents_id_fkey" FOREIGN KEY ("document_id") REFERENCES "chat_documents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_documents" ADD CONSTRAINT "chat_documents_site_id_chat_sites_id_fkey" FOREIGN KEY ("site_id") REFERENCES "chat_sites"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_documents" ADD CONSTRAINT "chat_documents_library_book_id_library_books_id_fkey" FOREIGN KEY ("library_book_id") REFERENCES "library_books"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_documents" ADD CONSTRAINT "chat_documents_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_conversation_id_chat_conversations_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "chat_conversations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_reviewed_by_users_id_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_sites" ADD CONSTRAINT "chat_sites_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_sites" ADD CONSTRAINT "chat_sites_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_sites" ADD CONSTRAINT "chat_sites_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;