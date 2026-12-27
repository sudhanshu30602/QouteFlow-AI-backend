CREATE TYPE "public"."email_status" AS ENUM('sending', 'sent', 'demo', 'failed');--> statement-breakpoint
CREATE TABLE "quote_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"status" "email_status" DEFAULT 'sending' NOT NULL,
	"to" text[] NOT NULL,
	"cc" text[] NOT NULL,
	"reply_to" text,
	"subject" text NOT NULL,
	"message" text NOT NULL,
	"file_name" text NOT NULL,
	"pdf" "bytea" NOT NULL,
	"pdf_sha256" text NOT NULL,
	"provider" text NOT NULL,
	"provider_message_id" text,
	"error" text,
	"attempts" integer DEFAULT 1 NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_emails_sent_check" CHECK (("quote_emails"."status" = 'sent') = ("quote_emails"."sent_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "quote_emails" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "quote_emails" ADD CONSTRAINT "quote_emails_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_emails" ADD CONSTRAINT "quote_emails_version_id_quote_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."quote_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_emails_request_idx" ON "quote_emails" USING btree ("organization_id","request_id");--> statement-breakpoint
CREATE INDEX "quote_emails_version_idx" ON "quote_emails" USING btree ("version_id","created_at");