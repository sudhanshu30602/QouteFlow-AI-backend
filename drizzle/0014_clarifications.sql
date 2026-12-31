ALTER TYPE "public"."ai_run_kind" ADD VALUE 'clarify';--> statement-breakpoint
CREATE TABLE "clarifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"rfq_id" uuid NOT NULL,
	"questions" jsonb NOT NULL,
	"subject" text NOT NULL,
	"message" text NOT NULL,
	"sent_by" uuid NOT NULL,
	"answer" text,
	"resolved" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answered_at" timestamp with time zone,
	"answered_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clarifications_answered_check" CHECK (("clarifications"."answer" is null) = ("clarifications"."answered_at" is null))
);
--> statement-breakpoint
ALTER TABLE "clarifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "clarifications" ADD CONSTRAINT "clarifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clarifications" ADD CONSTRAINT "clarifications_rfq_id_rfqs_id_fk" FOREIGN KEY ("rfq_id") REFERENCES "public"."rfqs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clarifications_rfq_idx" ON "clarifications" USING btree ("rfq_id","created_at");