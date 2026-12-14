CREATE TYPE "public"."extraction_status" AS ENUM('succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."rfq_status" AS ENUM('extracting', 'extracted', 'extraction_failed', 'reviewed');--> statement-breakpoint
CREATE TABLE "extraction_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rfq_id" uuid NOT NULL,
	"status" "extraction_status" NOT NULL,
	"model" text NOT NULL,
	"model_version" text,
	"prompt_version" text NOT NULL,
	"thinking" text,
	"latency_ms" integer,
	"input_tokens" integer,
	"output_tokens" integer,
	"thinking_tokens" integer,
	"attempts" integer,
	"output" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "extraction_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rfq_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rfq_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"description" text NOT NULL,
	"product_code" text,
	"quantity" numeric(14, 3),
	"unit" text,
	"specs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"target_price" numeric(14, 4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rfq_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rfqs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"status" "rfq_status" DEFAULT 'extracting' NOT NULL,
	"source_text" text NOT NULL,
	"customer_company" text,
	"customer_contact_name" text,
	"customer_email" text,
	"customer_phone" text,
	"rfq_reference" text,
	"requested_delivery_date" date,
	"delivery_location" text,
	"currency" char(3),
	"payment_terms" text,
	"notes" text,
	"missing_info" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"injection_suspected" boolean DEFAULT false NOT NULL,
	"confidence" numeric(3, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rfqs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_rfq_id_rfqs_id_fk" FOREIGN KEY ("rfq_id") REFERENCES "public"."rfqs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfq_items" ADD CONSTRAINT "rfq_items_rfq_id_rfqs_id_fk" FOREIGN KEY ("rfq_id") REFERENCES "public"."rfqs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfqs" ADD CONSTRAINT "rfqs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extraction_runs_rfq_idx" ON "extraction_runs" USING btree ("rfq_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rfq_items_rfq_idx" ON "rfq_items" USING btree ("rfq_id","position");--> statement-breakpoint
CREATE INDEX "rfqs_org_created_idx" ON "rfqs" USING btree ("organization_id","created_at" DESC NULLS LAST);