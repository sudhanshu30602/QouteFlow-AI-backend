ALTER TABLE "organizations" ADD COLUMN "min_margin_percent" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "cost" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "unit_cost" numeric(14, 4);