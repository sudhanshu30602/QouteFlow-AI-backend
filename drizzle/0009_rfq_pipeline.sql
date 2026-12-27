CREATE TYPE "public"."rfq_outcome" AS ENUM('won', 'lost', 'cancelled', 'closed');--> statement-breakpoint
CREATE TYPE "public"."rfq_priority" AS ENUM('low', 'normal', 'high', 'urgent');--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "priority" "rfq_priority" DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "outcome" "rfq_outcome";--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "outcome_reason" text;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "closed_by" uuid;--> statement-breakpoint
ALTER TABLE "rfqs" ADD CONSTRAINT "rfqs_owner_id_memberships_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."memberships"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rfqs_org_owner_idx" ON "rfqs" USING btree ("organization_id","owner_id");--> statement-breakpoint
CREATE INDEX "rfqs_org_due_idx" ON "rfqs" USING btree ("organization_id","due_date");--> statement-breakpoint
ALTER TABLE "rfqs" ADD CONSTRAINT "rfqs_closed_check" CHECK (("rfqs"."outcome" is null) = ("rfqs"."closed_at" is null));