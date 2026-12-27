-- Roles: "member" becomes "sales_rep" in place (existing rows keep working), then the new roles are added.
ALTER TYPE "public"."member_role" RENAME VALUE 'member' TO 'sales_rep';--> statement-breakpoint
ALTER TYPE "public"."member_role" ADD VALUE 'admin';--> statement-breakpoint
ALTER TYPE "public"."member_role" ADD VALUE 'sales_manager';--> statement-breakpoint
ALTER TYPE "public"."member_role" ADD VALUE 'procurement';--> statement-breakpoint
ALTER TYPE "public"."member_role" ADD VALUE 'approver';--> statement-breakpoint
ALTER TYPE "public"."member_role" ADD VALUE 'viewer';--> statement-breakpoint
CREATE TYPE "public"."approval_action" AS ENUM('submitted', 'approved', 'rejected', 'changes_requested', 'reopened');--> statement-breakpoint
ALTER TYPE "public"."quote_version_status" ADD VALUE 'pending_approval';--> statement-breakpoint
ALTER TYPE "public"."quote_version_status" ADD VALUE 'approved';--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "member_role" NOT NULL,
	"invited_by" uuid NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invitations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "quote_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"action" "approval_action" NOT NULL,
	"comment" text,
	"grand_total" numeric(16, 3) NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "quote_approvals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "deactivated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "approval_threshold" numeric(16, 3);--> statement-breakpoint
ALTER TABLE "quote_versions" ADD COLUMN "approval_reasons" jsonb;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_approvals" ADD CONSTRAINT "quote_approvals_version_id_quote_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."quote_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_open_idx" ON "invitations" USING btree ("organization_id","email") WHERE "invitations"."accepted_at" is null and "invitations"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "invitations_email_idx" ON "invitations" USING btree ("email");--> statement-breakpoint
CREATE INDEX "quote_approvals_version_idx" ON "quote_approvals" USING btree ("version_id","created_at");