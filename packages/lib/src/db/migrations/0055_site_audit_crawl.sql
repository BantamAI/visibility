CREATE TYPE "public"."site_audit_crawl_state" AS ENUM('pending', 'fetched', 'skipped');--> statement-breakpoint
CREATE TABLE "site_audit_crawl_urls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" text NOT NULL,
	"audit_id" uuid NOT NULL,
	"url" text NOT NULL,
	"found_via" text NOT NULL,
	"depth" smallint NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "site_audit_crawl_urls_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"deferred" text,
	"state" "site_audit_crawl_state" DEFAULT 'pending' NOT NULL,
	"skip_reason" text,
	"page_id" uuid,
	CONSTRAINT "site_audit_crawl_urls_audit_url_key" UNIQUE("audit_id","url"),
	CONSTRAINT "site_audit_crawl_urls_found_via_check" CHECK ("site_audit_crawl_urls"."found_via" IN ('sample', 'sitemap', 'link')),
	CONSTRAINT "site_audit_crawl_urls_depth_check" CHECK ("site_audit_crawl_urls"."depth" >= 0),
	CONSTRAINT "site_audit_crawl_urls_deferred_check" CHECK ("site_audit_crawl_urls"."deferred" IN ('translation', 'boilerplate')),
	CONSTRAINT "site_audit_crawl_urls_skip_reason_check" CHECK (("site_audit_crawl_urls"."state" = 'skipped') = ("site_audit_crawl_urls"."skip_reason" IS NOT NULL) AND "site_audit_crawl_urls"."skip_reason" IN ('non-html', 'robots', 'translation', 'boilerplate', 'page-limit', 'budget', 'crawl-delay', 'host-stopped')),
	CONSTRAINT "site_audit_crawl_urls_page_check" CHECK ("site_audit_crawl_urls"."state" = 'fetched' OR "site_audit_crawl_urls"."page_id" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "site_audit_crawl_urls" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "site_audit_settings" (
	"subject_id" text PRIMARY KEY NOT NULL,
	"page_limit" smallint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_audit_settings_page_limit_check" CHECK ("site_audit_settings"."page_limit" BETWEEN 50 AND 2000)
);
--> statement-breakpoint
ALTER TABLE "site_audit_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "site_audits" ADD COLUMN "heartbeat_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "site_audits" ADD COLUMN "leased_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "site_audit_crawl_urls" ADD CONSTRAINT "site_audit_crawl_urls_subject_id_brands_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_audit_crawl_urls" ADD CONSTRAINT "site_audit_crawl_urls_audit_fk" FOREIGN KEY ("audit_id","subject_id") REFERENCES "public"."site_audits"("id","subject_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_audit_crawl_urls" ADD CONSTRAINT "site_audit_crawl_urls_page_fk" FOREIGN KEY ("page_id","audit_id","subject_id") REFERENCES "public"."site_audit_pages"("id","audit_id","subject_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_audit_settings" ADD CONSTRAINT "site_audit_settings_subject_id_brands_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_audit_crawl_urls_subject_id_idx" ON "site_audit_crawl_urls" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "site_audit_crawl_urls_frontier_idx" ON "site_audit_crawl_urls" USING btree ("audit_id","depth","seq") WHERE "site_audit_crawl_urls"."state" = 'pending';--> statement-breakpoint
SELECT tenancy.scope_to_subject('site_audit_crawl_urls');
--> statement-breakpoint
SELECT tenancy.scope_to_subject('site_audit_settings');
