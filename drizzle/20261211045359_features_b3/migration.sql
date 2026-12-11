CREATE TYPE "xp_source" AS ENUM('sanskrit', 'quiz');--> statement-breakpoint
CREATE TYPE "scripture_kind" AS ENUM('gita', 'upanishad');--> statement-breakpoint
CREATE TYPE "sanskrit_exercise_type" AS ENUM('matching', 'fill_blank', 'mcq', 'pronunciation', 'flashcard');--> statement-breakpoint
CREATE TYPE "quiz_difficulty" AS ENUM('easy', 'medium', 'hard');--> statement-breakpoint
CREATE TABLE "badges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"description" jsonb,
	"icon_key" text,
	"rule" jsonb NOT NULL,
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
CREATE TABLE "user_badges" (
	"user_id" uuid,
	"badge_id" uuid,
	"awarded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_badges_pkey" PRIMARY KEY("user_id","badge_id")
);
--> statement-breakpoint
CREATE TABLE "xp_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"source" "xp_source" NOT NULL,
	"amount" integer NOT NULL,
	"ref_type" text NOT NULL,
	"ref_id" text NOT NULL,
	"date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_enrollments" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"started_on" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"paused_on" date,
	"offset_days" integer DEFAULT 0 NOT NULL,
	"completed_days" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"reminder_time" time,
	"client_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reading_plan_days" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"plan_id" uuid NOT NULL,
	"day" integer NOT NULL,
	"text_id" uuid NOT NULL,
	"from_sort_key" integer NOT NULL,
	"to_sort_key" integer NOT NULL,
	"title" jsonb
);
--> statement-breakpoint
CREATE TABLE "reading_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"text_id" uuid,
	"title" jsonb NOT NULL,
	"description" jsonb,
	"days" integer NOT NULL,
	"is_custom" boolean DEFAULT false NOT NULL,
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
CREATE TABLE "scripture_chapters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"text_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" jsonb NOT NULL,
	"summary" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scripture_commentaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"verse_id" uuid NOT NULL,
	"author" text NOT NULL,
	"tradition" "tradition" DEFAULT 'general'::"tradition" NOT NULL,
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
CREATE TABLE "scripture_texts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"kind" "scripture_kind" NOT NULL,
	"title" jsonb NOT NULL,
	"description" jsonb,
	"tradition" "tradition" DEFAULT 'general'::"tradition" NOT NULL,
	"cover_key" text,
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
CREATE TABLE "scripture_verses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"text_id" uuid NOT NULL,
	"chapter_id" uuid NOT NULL,
	"chapter" integer NOT NULL,
	"number" integer NOT NULL,
	"sort_key" integer NOT NULL,
	"devanagari" text NOT NULL,
	"transliteration" jsonb,
	"word_meanings" jsonb DEFAULT '[]' NOT NULL,
	"translation" jsonb NOT NULL,
	"audio_key" text,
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
CREATE TABLE "verse_bookmarks" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"verse_id" uuid NOT NULL,
	"client_updated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verse_notes" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"verse_id" uuid NOT NULL,
	"body_encrypted" text NOT NULL,
	"client_updated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verse_reads" (
	"user_id" uuid,
	"verse_id" uuid,
	"text_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "verse_reads_pkey" PRIMARY KEY("user_id","verse_id")
);
--> statement-breakpoint
CREATE TABLE "daily_assignments" (
	"date" date,
	"kind" text,
	"item_id" uuid NOT NULL,
	"auto" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_assignments_pkey" PRIMARY KEY("date","kind")
);
--> statement-breakpoint
CREATE TABLE "daily_mantras" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"sanskrit" text NOT NULL,
	"transliteration" jsonb,
	"meaning" jsonb NOT NULL,
	"audio_key" text,
	"scheduled_date" date UNIQUE,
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
CREATE TABLE "motivational_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"kind" text DEFAULT 'quote' NOT NULL,
	"body" jsonb NOT NULL,
	"author" text,
	"image_key" text,
	"scheduled_date" date UNIQUE,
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
CREATE TABLE "library_book_pages" (
	"book_id" uuid,
	"page" integer,
	"text" text NOT NULL,
	CONSTRAINT "library_book_pages_pkey" PRIMARY KEY("book_id","page")
);
--> statement-breakpoint
CREATE TABLE "library_bookmarks" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"page" integer NOT NULL,
	"label" text,
	"client_updated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library_books" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"title" jsonb NOT NULL,
	"author" text,
	"description" jsonb,
	"category_id" uuid,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"language" text DEFAULT 'bn' NOT NULL,
	"pdf_key" text NOT NULL,
	"cover_key" text,
	"page_count" integer,
	"file_size" integer,
	"text_indexed_at" timestamp with time zone,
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
CREATE TABLE "library_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"description" jsonb,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library_positions" (
	"user_id" uuid,
	"book_id" uuid,
	"page" integer NOT NULL,
	"zoom" double precision DEFAULT 1 NOT NULL,
	"client_updated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_positions_pkey" PRIMARY KEY("user_id","book_id")
);
--> statement-breakpoint
CREATE TABLE "sanskrit_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"exercise_id" uuid NOT NULL,
	"correct" boolean NOT NULL,
	"score" integer NOT NULL,
	"answer" jsonb,
	"recording_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sanskrit_certificates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"test_id" uuid NOT NULL,
	"code" text NOT NULL UNIQUE,
	"recipient_name" text NOT NULL,
	"title" text NOT NULL,
	"score" integer NOT NULL,
	"pdf_key" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sanskrit_courses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"title" jsonb NOT NULL,
	"description" jsonb,
	"level" integer DEFAULT 1 NOT NULL,
	"cover_key" text,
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
CREATE TABLE "sanskrit_exercises" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"lesson_id" uuid,
	"test_id" uuid,
	"position" integer DEFAULT 0 NOT NULL,
	"type" "sanskrit_exercise_type" NOT NULL,
	"prompt" jsonb NOT NULL,
	"data" jsonb NOT NULL,
	"explanation" jsonb,
	"xp" integer DEFAULT 5 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sanskrit_lesson_progress" (
	"user_id" uuid,
	"lesson_id" uuid,
	"score" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sanskrit_lesson_progress_pkey" PRIMARY KEY("user_id","lesson_id")
);
--> statement-breakpoint
CREATE TABLE "sanskrit_lessons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"course_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"title" jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"blocks" jsonb DEFAULT '[]' NOT NULL,
	"xp" integer DEFAULT 10 NOT NULL,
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
CREATE TABLE "sanskrit_srs" (
	"user_id" uuid,
	"card_id" text,
	"ease" double precision DEFAULT 2.5 NOT NULL,
	"interval_days" integer DEFAULT 0 NOT NULL,
	"reps" integer DEFAULT 0 NOT NULL,
	"reviews" integer DEFAULT 0 NOT NULL,
	"due_on" date NOT NULL,
	"last_reviewed_at" timestamp with time zone,
	"client_updated_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sanskrit_srs_pkey" PRIMARY KEY("user_id","card_id")
);
--> statement-breakpoint
CREATE TABLE "sanskrit_test_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"test_id" uuid NOT NULL,
	"score" integer NOT NULL,
	"passed" boolean NOT NULL,
	"answers" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sanskrit_tests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"course_id" uuid,
	"level" integer DEFAULT 1 NOT NULL,
	"title" jsonb NOT NULL,
	"passing_score" integer DEFAULT 70 NOT NULL,
	"certificate" boolean DEFAULT false NOT NULL,
	"time_limit_seconds" integer,
	"xp" integer DEFAULT 50 NOT NULL,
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
CREATE TABLE "sanskrit_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"course_id" uuid NOT NULL,
	"title" jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sanskrit_words" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"devanagari" text NOT NULL,
	"transliteration" text NOT NULL,
	"meaning" jsonb NOT NULL,
	"part_of_speech" text,
	"example" text,
	"audio_key" text,
	"scheduled_date" date UNIQUE,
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
CREATE TABLE "quiz_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" uuid NOT NULL,
	"quiz_id" uuid NOT NULL,
	"question_ids" uuid[] NOT NULL,
	"answers" jsonb,
	"correct" integer,
	"total" integer NOT NULL,
	"xp" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "quiz_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"name" jsonb NOT NULL,
	"description" jsonb,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quiz_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"category_id" uuid,
	"difficulty" "quiz_difficulty" DEFAULT 'easy'::"quiz_difficulty" NOT NULL,
	"type" text DEFAULT 'mcq' NOT NULL,
	"question" jsonb NOT NULL,
	"options" jsonb NOT NULL,
	"correct_index" integer NOT NULL,
	"explanation" jsonb,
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
CREATE TABLE "quizzes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"slug" text NOT NULL UNIQUE,
	"kind" text DEFAULT 'topic' NOT NULL,
	"title" jsonb NOT NULL,
	"description" jsonb,
	"category_id" uuid,
	"difficulty" "quiz_difficulty",
	"question_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"question_count" integer DEFAULT 10 NOT NULL,
	"scheduled_date" date UNIQUE,
	"time_limit_seconds" integer,
	"xp_per_correct" integer DEFAULT 2 NOT NULL,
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
CREATE UNIQUE INDEX "xp_events_user_ref" ON "xp_events" ("user_id","ref_type","ref_id");--> statement-breakpoint
CREATE INDEX "xp_events_source_created_at_index" ON "xp_events" ("source","created_at");--> statement-breakpoint
CREATE INDEX "xp_events_user_id_source_date_index" ON "xp_events" ("user_id","source","date");--> statement-breakpoint
CREATE INDEX "plan_enrollments_user_id_updated_at_index" ON "plan_enrollments" ("user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_enrollments_user_plan" ON "plan_enrollments" ("user_id","plan_id");--> statement-breakpoint
CREATE INDEX "reading_plan_days_plan_id_day_index" ON "reading_plan_days" ("plan_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "scripture_chapters_text_number" ON "scripture_chapters" ("text_id","number");--> statement-breakpoint
CREATE INDEX "scripture_commentaries_verse_id_index" ON "scripture_commentaries" ("verse_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scripture_verses_text_ref" ON "scripture_verses" ("text_id","chapter","number");--> statement-breakpoint
CREATE INDEX "scripture_verses_text_id_sort_key_index" ON "scripture_verses" ("text_id","sort_key");--> statement-breakpoint
CREATE INDEX "scripture_verses_status_index" ON "scripture_verses" ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "verse_bookmarks_user_verse" ON "verse_bookmarks" ("user_id","verse_id");--> statement-breakpoint
CREATE INDEX "verse_bookmarks_user_id_updated_at_index" ON "verse_bookmarks" ("user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "verse_notes_user_verse" ON "verse_notes" ("user_id","verse_id");--> statement-breakpoint
CREATE INDEX "verse_notes_user_id_updated_at_index" ON "verse_notes" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "verse_reads_user_id_text_id_index" ON "verse_reads" ("user_id","text_id");--> statement-breakpoint
CREATE INDEX "verse_reads_user_id_read_at_index" ON "verse_reads" ("user_id","read_at");--> statement-breakpoint
CREATE INDEX "library_book_pages_text_trgm" ON "library_book_pages" USING gin ("text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "library_bookmarks_user_id_book_id_index" ON "library_bookmarks" ("user_id","book_id");--> statement-breakpoint
CREATE INDEX "library_bookmarks_user_id_updated_at_index" ON "library_bookmarks" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "library_books_status_category_id_index" ON "library_books" ("status","category_id");--> statement-breakpoint
CREATE INDEX "library_books_tags_idx" ON "library_books" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "library_positions_user_id_updated_at_index" ON "library_positions" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "sanskrit_attempts_user_id_exercise_id_index" ON "sanskrit_attempts" ("user_id","exercise_id");--> statement-breakpoint
CREATE INDEX "sanskrit_exercises_lesson_id_position_index" ON "sanskrit_exercises" ("lesson_id","position");--> statement-breakpoint
CREATE INDEX "sanskrit_exercises_test_id_position_index" ON "sanskrit_exercises" ("test_id","position");--> statement-breakpoint
CREATE INDEX "sanskrit_lessons_unit_id_position_index" ON "sanskrit_lessons" ("unit_id","position");--> statement-breakpoint
CREATE INDEX "sanskrit_lessons_course_id_index" ON "sanskrit_lessons" ("course_id");--> statement-breakpoint
CREATE INDEX "sanskrit_srs_user_id_due_on_index" ON "sanskrit_srs" ("user_id","due_on");--> statement-breakpoint
CREATE INDEX "sanskrit_srs_user_id_updated_at_index" ON "sanskrit_srs" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "sanskrit_test_attempts_user_id_test_id_index" ON "sanskrit_test_attempts" ("user_id","test_id");--> statement-breakpoint
CREATE INDEX "sanskrit_units_course_id_position_index" ON "sanskrit_units" ("course_id","position");--> statement-breakpoint
CREATE INDEX "quiz_attempts_user_id_quiz_id_index" ON "quiz_attempts" ("user_id","quiz_id");--> statement-breakpoint
CREATE INDEX "quiz_attempts_quiz_id_completed_at_index" ON "quiz_attempts" ("quiz_id","completed_at");--> statement-breakpoint
CREATE INDEX "quiz_questions_status_category_id_difficulty_index" ON "quiz_questions" ("status","category_id","difficulty");--> statement-breakpoint
ALTER TABLE "badges" ADD CONSTRAINT "badges_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "badges" ADD CONSTRAINT "badges_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "badges" ADD CONSTRAINT "badges_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "user_badges" ADD CONSTRAINT "user_badges_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_badges" ADD CONSTRAINT "user_badges_badge_id_badges_id_fkey" FOREIGN KEY ("badge_id") REFERENCES "badges"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plan_enrollments" ADD CONSTRAINT "plan_enrollments_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plan_enrollments" ADD CONSTRAINT "plan_enrollments_plan_id_reading_plans_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "reading_plans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reading_plan_days" ADD CONSTRAINT "reading_plan_days_plan_id_reading_plans_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "reading_plans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reading_plan_days" ADD CONSTRAINT "reading_plan_days_text_id_scripture_texts_id_fkey" FOREIGN KEY ("text_id") REFERENCES "scripture_texts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reading_plans" ADD CONSTRAINT "reading_plans_text_id_scripture_texts_id_fkey" FOREIGN KEY ("text_id") REFERENCES "scripture_texts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reading_plans" ADD CONSTRAINT "reading_plans_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "reading_plans" ADD CONSTRAINT "reading_plans_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "reading_plans" ADD CONSTRAINT "reading_plans_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "scripture_chapters" ADD CONSTRAINT "scripture_chapters_text_id_scripture_texts_id_fkey" FOREIGN KEY ("text_id") REFERENCES "scripture_texts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scripture_commentaries" ADD CONSTRAINT "scripture_commentaries_verse_id_scripture_verses_id_fkey" FOREIGN KEY ("verse_id") REFERENCES "scripture_verses"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scripture_commentaries" ADD CONSTRAINT "scripture_commentaries_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "scripture_commentaries" ADD CONSTRAINT "scripture_commentaries_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "scripture_commentaries" ADD CONSTRAINT "scripture_commentaries_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "scripture_texts" ADD CONSTRAINT "scripture_texts_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "scripture_texts" ADD CONSTRAINT "scripture_texts_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "scripture_texts" ADD CONSTRAINT "scripture_texts_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "scripture_verses" ADD CONSTRAINT "scripture_verses_text_id_scripture_texts_id_fkey" FOREIGN KEY ("text_id") REFERENCES "scripture_texts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scripture_verses" ADD CONSTRAINT "scripture_verses_chapter_id_scripture_chapters_id_fkey" FOREIGN KEY ("chapter_id") REFERENCES "scripture_chapters"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scripture_verses" ADD CONSTRAINT "scripture_verses_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "scripture_verses" ADD CONSTRAINT "scripture_verses_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "scripture_verses" ADD CONSTRAINT "scripture_verses_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "verse_bookmarks" ADD CONSTRAINT "verse_bookmarks_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "verse_bookmarks" ADD CONSTRAINT "verse_bookmarks_verse_id_scripture_verses_id_fkey" FOREIGN KEY ("verse_id") REFERENCES "scripture_verses"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "verse_notes" ADD CONSTRAINT "verse_notes_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "verse_notes" ADD CONSTRAINT "verse_notes_verse_id_scripture_verses_id_fkey" FOREIGN KEY ("verse_id") REFERENCES "scripture_verses"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "verse_reads" ADD CONSTRAINT "verse_reads_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "verse_reads" ADD CONSTRAINT "verse_reads_verse_id_scripture_verses_id_fkey" FOREIGN KEY ("verse_id") REFERENCES "scripture_verses"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "verse_reads" ADD CONSTRAINT "verse_reads_text_id_scripture_texts_id_fkey" FOREIGN KEY ("text_id") REFERENCES "scripture_texts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "daily_mantras" ADD CONSTRAINT "daily_mantras_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "daily_mantras" ADD CONSTRAINT "daily_mantras_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "daily_mantras" ADD CONSTRAINT "daily_mantras_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "motivational_items" ADD CONSTRAINT "motivational_items_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "motivational_items" ADD CONSTRAINT "motivational_items_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "motivational_items" ADD CONSTRAINT "motivational_items_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "library_book_pages" ADD CONSTRAINT "library_book_pages_book_id_library_books_id_fkey" FOREIGN KEY ("book_id") REFERENCES "library_books"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "library_bookmarks" ADD CONSTRAINT "library_bookmarks_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "library_bookmarks" ADD CONSTRAINT "library_bookmarks_book_id_library_books_id_fkey" FOREIGN KEY ("book_id") REFERENCES "library_books"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "library_books" ADD CONSTRAINT "library_books_category_id_library_categories_id_fkey" FOREIGN KEY ("category_id") REFERENCES "library_categories"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "library_books" ADD CONSTRAINT "library_books_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "library_books" ADD CONSTRAINT "library_books_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "library_books" ADD CONSTRAINT "library_books_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "library_positions" ADD CONSTRAINT "library_positions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "library_positions" ADD CONSTRAINT "library_positions_book_id_library_books_id_fkey" FOREIGN KEY ("book_id") REFERENCES "library_books"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_attempts" ADD CONSTRAINT "sanskrit_attempts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_attempts" ADD CONSTRAINT "sanskrit_attempts_exercise_id_sanskrit_exercises_id_fkey" FOREIGN KEY ("exercise_id") REFERENCES "sanskrit_exercises"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_certificates" ADD CONSTRAINT "sanskrit_certificates_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_certificates" ADD CONSTRAINT "sanskrit_certificates_test_id_sanskrit_tests_id_fkey" FOREIGN KEY ("test_id") REFERENCES "sanskrit_tests"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_courses" ADD CONSTRAINT "sanskrit_courses_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_courses" ADD CONSTRAINT "sanskrit_courses_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_courses" ADD CONSTRAINT "sanskrit_courses_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_exercises" ADD CONSTRAINT "sanskrit_exercises_lesson_id_sanskrit_lessons_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "sanskrit_lessons"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_exercises" ADD CONSTRAINT "sanskrit_exercises_test_id_sanskrit_tests_id_fkey" FOREIGN KEY ("test_id") REFERENCES "sanskrit_tests"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_lesson_progress" ADD CONSTRAINT "sanskrit_lesson_progress_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_lesson_progress" ADD CONSTRAINT "sanskrit_lesson_progress_lesson_id_sanskrit_lessons_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "sanskrit_lessons"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_lessons" ADD CONSTRAINT "sanskrit_lessons_course_id_sanskrit_courses_id_fkey" FOREIGN KEY ("course_id") REFERENCES "sanskrit_courses"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_lessons" ADD CONSTRAINT "sanskrit_lessons_unit_id_sanskrit_units_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "sanskrit_units"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_lessons" ADD CONSTRAINT "sanskrit_lessons_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_lessons" ADD CONSTRAINT "sanskrit_lessons_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_lessons" ADD CONSTRAINT "sanskrit_lessons_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_srs" ADD CONSTRAINT "sanskrit_srs_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_test_attempts" ADD CONSTRAINT "sanskrit_test_attempts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_test_attempts" ADD CONSTRAINT "sanskrit_test_attempts_test_id_sanskrit_tests_id_fkey" FOREIGN KEY ("test_id") REFERENCES "sanskrit_tests"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_tests" ADD CONSTRAINT "sanskrit_tests_course_id_sanskrit_courses_id_fkey" FOREIGN KEY ("course_id") REFERENCES "sanskrit_courses"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_tests" ADD CONSTRAINT "sanskrit_tests_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_tests" ADD CONSTRAINT "sanskrit_tests_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_tests" ADD CONSTRAINT "sanskrit_tests_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_units" ADD CONSTRAINT "sanskrit_units_course_id_sanskrit_courses_id_fkey" FOREIGN KEY ("course_id") REFERENCES "sanskrit_courses"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sanskrit_words" ADD CONSTRAINT "sanskrit_words_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_words" ADD CONSTRAINT "sanskrit_words_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sanskrit_words" ADD CONSTRAINT "sanskrit_words_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_quiz_id_quizzes_id_fkey" FOREIGN KEY ("quiz_id") REFERENCES "quizzes"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "quiz_questions" ADD CONSTRAINT "quiz_questions_category_id_quiz_categories_id_fkey" FOREIGN KEY ("category_id") REFERENCES "quiz_categories"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "quiz_questions" ADD CONSTRAINT "quiz_questions_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "quiz_questions" ADD CONSTRAINT "quiz_questions_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "quiz_questions" ADD CONSTRAINT "quiz_questions_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "quizzes" ADD CONSTRAINT "quizzes_category_id_quiz_categories_id_fkey" FOREIGN KEY ("category_id") REFERENCES "quiz_categories"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "quizzes" ADD CONSTRAINT "quizzes_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "quizzes" ADD CONSTRAINT "quizzes_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "quizzes" ADD CONSTRAINT "quizzes_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;