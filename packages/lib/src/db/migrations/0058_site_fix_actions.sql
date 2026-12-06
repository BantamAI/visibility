ALTER TYPE "public"."subject_action_kind" ADD VALUE 'site_fix';--> statement-breakpoint
ALTER TABLE "subject_actions" DROP CONSTRAINT "subject_actions_prompt_ids_check";--> statement-breakpoint
ALTER TABLE "site_audits" ADD COLUMN "focus" jsonb;--> statement-breakpoint
ALTER TABLE "subject_actions" ADD COLUMN "audit_id" uuid;--> statement-breakpoint
ALTER TABLE "subject_actions" ADD COLUMN "check_id" text;--> statement-breakpoint
ALTER TABLE "subject_actions" ADD COLUMN "page_urls" text[];--> statement-breakpoint
ALTER TABLE "subject_actions" ADD COLUMN "recheck_audit_id" uuid;--> statement-breakpoint
ALTER TABLE "subject_actions" ADD CONSTRAINT "subject_actions_site_fix_check" CHECK (("subject_actions"."audit_id" IS NULL) = ("subject_actions"."check_id" IS NULL) AND ("subject_actions"."audit_id" IS NULL) = ("subject_actions"."page_urls" IS NULL) AND ("subject_actions"."audit_id" IS NOT NULL OR "subject_actions"."recheck_audit_id" IS NULL));--> statement-breakpoint
ALTER TABLE "subject_actions" ADD CONSTRAINT "subject_actions_prompt_ids_check" CHECK (cardinality("subject_actions"."prompt_ids") >= 1 OR "subject_actions"."audit_id" IS NOT NULL);