CREATE TYPE "public"."fact_claim_kind" AS ENUM('hours', 'phone', 'service_area', 'service', 'licensed', 'insured', 'status', 'price');--> statement-breakpoint
CREATE TYPE "public"."operating_status" AS ENUM('operating', 'temporarily_closed', 'permanently_closed');--> statement-breakpoint
CREATE TABLE "answer_fact_claims" (
	"run_id" uuid NOT NULL,
	"subject_id" text NOT NULL,
	"position" smallint NOT NULL,
	"kind" "fact_claim_kind" NOT NULL,
	"passage" text NOT NULL,
	"source_url" text,
	"claim" jsonb NOT NULL,
	CONSTRAINT "answer_fact_claims_pk" PRIMARY KEY("run_id","position"),
	CONSTRAINT "answer_fact_claims_position_check" CHECK ("answer_fact_claims"."position" >= 1),
	CONSTRAINT "answer_fact_claims_kind_check" CHECK ("answer_fact_claims"."claim"->>'kind' = "answer_fact_claims"."kind"::text)
);
--> statement-breakpoint
ALTER TABLE "answer_fact_claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "subject_facts" (
	"subject_id" text PRIMARY KEY NOT NULL,
	"hours" jsonb,
	"emergency_24h" boolean,
	"other_phones" text[] DEFAULT '{}' NOT NULL,
	"licensed" boolean,
	"license_numbers" text[] DEFAULT '{}' NOT NULL,
	"insured" boolean,
	"status" "operating_status",
	"other_services" text[] DEFAULT '{}' NOT NULL,
	"services_not_offered" text[] DEFAULT '{}' NOT NULL,
	"prices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subject_facts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "run_locations" ADD COLUMN "fact_claims_version" smallint;--> statement-breakpoint
ALTER TABLE "answer_fact_claims" ADD CONSTRAINT "answer_fact_claims_run_id_prompt_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."prompt_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subject_facts" ADD CONSTRAINT "subject_facts_subject_id_brands_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "answer_fact_claims_subject_id_idx" ON "answer_fact_claims" USING btree ("subject_id");--> statement-breakpoint
CREATE TRIGGER answer_fact_claims_subject BEFORE INSERT OR UPDATE ON "answer_fact_claims"
	FOR EACH ROW EXECUTE FUNCTION tenancy.subject_from_run();
--> statement-breakpoint
SELECT tenancy.scope_to_subject('answer_fact_claims');--> statement-breakpoint
SELECT tenancy.scope_to_subject('subject_facts');
