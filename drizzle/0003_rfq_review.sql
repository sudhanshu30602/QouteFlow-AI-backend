ALTER TABLE "rfq_items" ADD COLUMN "extracted_index" integer;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "reviewed_by" uuid;--> statement-breakpoint
-- Until now every item came from the extraction, in order.
UPDATE "rfq_items" SET "extracted_index" = "position";
