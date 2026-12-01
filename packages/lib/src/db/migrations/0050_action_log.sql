CREATE TYPE "public"."subject_action_kind" AS ENUM('opportunity', 'citation_gap', 'fact_mismatch');--> statement-breakpoint
CREATE TABLE "subject_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" text NOT NULL,
	"kind" "subject_action_kind" NOT NULL,
	"item_key" text NOT NULL,
	"title" text NOT NULL,
	"fact_kind" "fact_claim_kind",
	"area_id" uuid,
	"prompt_ids" uuid[] NOT NULL,
	"note" text,
	"done_on" date NOT NULL,
	"recheck_after_days" smallint DEFAULT 14 NOT NULL,
	"marked_by" text NOT NULL,
	"recheck_started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subject_actions_id_subject_id_key" UNIQUE("id","subject_id"),
	CONSTRAINT "subject_actions_fact_kind_check" CHECK (("subject_actions"."kind" = 'fact_mismatch') = ("subject_actions"."fact_kind" IS NOT NULL)),
	CONSTRAINT "subject_actions_item_key_check" CHECK (btrim("subject_actions"."item_key") <> ''),
	CONSTRAINT "subject_actions_title_check" CHECK (btrim("subject_actions"."title") <> ''),
	CONSTRAINT "subject_actions_prompt_ids_check" CHECK (cardinality("subject_actions"."prompt_ids") >= 1),
	CONSTRAINT "subject_actions_recheck_after_days_check" CHECK ("subject_actions"."recheck_after_days" BETWEEN 1 AND 90)
);
--> statement-breakpoint
ALTER TABLE "subject_actions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "grid_scans" ADD COLUMN "action_id" uuid;--> statement-breakpoint
ALTER TABLE "subject_actions" ADD CONSTRAINT "subject_actions_subject_id_brands_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subject_actions_subject_id_idx" ON "subject_actions" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "subject_actions_recheck_due_idx" ON "subject_actions" USING btree ("done_on","recheck_after_days") WHERE "subject_actions"."recheck_started_at" IS NULL;--> statement-breakpoint
ALTER TABLE "grid_scans" ADD CONSTRAINT "grid_scans_action_fk" FOREIGN KEY ("action_id","subject_id") REFERENCES "public"."subject_actions"("id","subject_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "grid_scans_action_id_idx" ON "grid_scans" USING btree ("action_id") WHERE "grid_scans"."action_id" IS NOT NULL;--> statement-breakpoint
SELECT tenancy.scope_to_subject('subject_actions');