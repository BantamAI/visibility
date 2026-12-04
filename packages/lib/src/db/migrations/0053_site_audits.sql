CREATE TYPE "public"."site_audit_check_status" AS ENUM('pass', 'warn', 'fail', 'info', 'not_checked');--> statement-breakpoint
CREATE TYPE "public"."site_audit_flow" AS ENUM('quick', 'full');--> statement-breakpoint
CREATE TYPE "public"."site_audit_status" AS ENUM('queued', 'running', 'complete', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."site_audit_trigger" AS ENUM('manual', 'schedule', 'recheck');--> statement-breakpoint
CREATE TABLE "site_audit_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" text NOT NULL,
	"audit_id" uuid NOT NULL,
	"url" text NOT NULL,
	"final_url" text,
	"http_status" smallint,
	"priority" text[] DEFAULT '{}'::text[] NOT NULL,
	"content_hash" text,
	"fetched_at" timestamp with time zone,
	CONSTRAINT "site_audit_pages_audit_url_key" UNIQUE("audit_id","url"),
	CONSTRAINT "site_audit_pages_id_audit_subject_key" UNIQUE("id","audit_id","subject_id"),
	CONSTRAINT "site_audit_pages_priority_check" CHECK ("site_audit_pages"."priority" <@ ARRAY['homepage', 'cited', 'losing-service', 'search-console']::text[]),
	CONSTRAINT "site_audit_pages_content_hash_check" CHECK ("site_audit_pages"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "site_audit_pages_fetched_check" CHECK (("site_audit_pages"."http_status" IS NULL) = ("site_audit_pages"."fetched_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "site_audit_pages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "site_audit_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" text NOT NULL,
	"audit_id" uuid NOT NULL,
	"page_id" uuid,
	"check_id" text NOT NULL,
	"status" "site_audit_check_status" NOT NULL,
	"evidence" jsonb NOT NULL,
	"fix" text,
	CONSTRAINT "site_audit_results_check_key" UNIQUE NULLS NOT DISTINCT("audit_id","check_id","page_id"),
	CONSTRAINT "site_audit_results_check_id_check" CHECK (btrim("site_audit_results"."check_id") <> '')
);
--> statement-breakpoint
ALTER TABLE "site_audit_results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "site_audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" text NOT NULL,
	"flow" "site_audit_flow" NOT NULL,
	"status" "site_audit_status" DEFAULT 'queued' NOT NULL,
	"trigger" "site_audit_trigger" NOT NULL,
	"requested_by" text,
	"website" text NOT NULL,
	"catalog_version" integer NOT NULL,
	"requests_limit" integer NOT NULL,
	"requests_used" integer DEFAULT 0 NOT NULL,
	"pages_planned" integer NOT NULL,
	"pages_audited" integer DEFAULT 0 NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"score" smallint,
	"checked_share" double precision,
	"tier_subtotals" jsonb,
	"cap" jsonb,
	"scored_version" integer,
	"cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "site_audits_id_subject_id_key" UNIQUE("id","subject_id"),
	CONSTRAINT "site_audits_website_check" CHECK (btrim("site_audits"."website") <> ''),
	CONSTRAINT "site_audits_requests_check" CHECK ("site_audits"."requests_limit" > 0 AND "site_audits"."requests_used" BETWEEN 0 AND "site_audits"."requests_limit"),
	CONSTRAINT "site_audits_pages_check" CHECK ("site_audits"."pages_planned" > 0 AND "site_audits"."pages_audited" BETWEEN 0 AND "site_audits"."pages_planned"),
	CONSTRAINT "site_audits_score_check" CHECK ("site_audits"."score" BETWEEN 0 AND 100),
	CONSTRAINT "site_audits_checked_share_check" CHECK ("site_audits"."checked_share" BETWEEN 0 AND 1),
	CONSTRAINT "site_audits_started_check" CHECK ("site_audits"."status" NOT IN ('running', 'complete') OR "site_audits"."started_at" IS NOT NULL),
	CONSTRAINT "site_audits_settled_check" CHECK (("site_audits"."status" IN ('queued', 'running')) = ("site_audits"."completed_at" IS NULL)),
	CONSTRAINT "site_audits_scored_check" CHECK (("site_audits"."status" = 'complete') = ("site_audits"."scored_version" IS NOT NULL AND "site_audits"."checked_share" IS NOT NULL AND "site_audits"."tier_subtotals" IS NOT NULL)),
	CONSTRAINT "site_audits_error_check" CHECK (("site_audits"."status" = 'failed') = ("site_audits"."error" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "site_audits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD CONSTRAINT "site_audit_pages_subject_id_brands_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_audit_pages" ADD CONSTRAINT "site_audit_pages_audit_fk" FOREIGN KEY ("audit_id","subject_id") REFERENCES "public"."site_audits"("id","subject_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_audit_results" ADD CONSTRAINT "site_audit_results_subject_id_brands_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_audit_results" ADD CONSTRAINT "site_audit_results_audit_fk" FOREIGN KEY ("audit_id","subject_id") REFERENCES "public"."site_audits"("id","subject_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_audit_results" ADD CONSTRAINT "site_audit_results_page_fk" FOREIGN KEY ("page_id","audit_id","subject_id") REFERENCES "public"."site_audit_pages"("id","audit_id","subject_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_audits" ADD CONSTRAINT "site_audits_subject_id_brands_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_audit_pages_subject_id_idx" ON "site_audit_pages" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "site_audit_results_subject_id_idx" ON "site_audit_results" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "site_audits_subject_id_idx" ON "site_audits" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "site_audits_subject_created_idx" ON "site_audits" USING btree ("subject_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "site_audits_one_active_idx" ON "site_audits" USING btree ("subject_id") WHERE "site_audits"."status" IN ('queued', 'running');--> statement-breakpoint
SELECT tenancy.scope_to_subject('site_audits');
--> statement-breakpoint
SELECT tenancy.scope_to_subject('site_audit_pages');
--> statement-breakpoint
SELECT tenancy.scope_to_subject('site_audit_results');
