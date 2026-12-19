CREATE TYPE "public"."ai_run_kind" AS ENUM('extract', 'transcribe');--> statement-breakpoint
CREATE TYPE "public"."rfq_source_kind" AS ENUM('text', 'document');--> statement-breakpoint
CREATE TABLE "rfq_documents" (
	"rfq_id" uuid PRIMARY KEY NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" char(64) NOT NULL,
	"data" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rfq_documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "kind" "ai_run_kind" DEFAULT 'extract' NOT NULL;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "source_kind" "rfq_source_kind" DEFAULT 'text' NOT NULL;--> statement-breakpoint
ALTER TABLE "rfq_documents" ADD CONSTRAINT "rfq_documents_rfq_id_rfqs_id_fk" FOREIGN KEY ("rfq_id") REFERENCES "public"."rfqs"("id") ON DELETE cascade ON UPDATE no action;