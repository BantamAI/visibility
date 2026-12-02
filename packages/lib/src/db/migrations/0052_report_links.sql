CREATE TYPE "public"."report_link_kind" AS ENUM('client', 'prospect');--> statement-breakpoint
CREATE TABLE "report_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" text NOT NULL,
	"kind" "report_link_kind" NOT NULL,
	"token_hash" text NOT NULL,
	"label" text NOT NULL,
	"lookback_days" smallint DEFAULT 30 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"views" integer DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	CONSTRAINT "report_links_token_hash_check" CHECK ("report_links"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "report_links_label_check" CHECK (btrim("report_links"."label") <> ''),
	CONSTRAINT "report_links_lookback_days_check" CHECK ("report_links"."lookback_days" BETWEEN 7 AND 365),
	CONSTRAINT "report_links_revoked_check" CHECK (("report_links"."revoked_at" IS NULL) = ("report_links"."revoked_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "report_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "report_links" ADD CONSTRAINT "report_links_subject_id_brands_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_links_subject_id_idx" ON "report_links" USING btree ("subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "report_links_token_hash_idx" ON "report_links" USING btree ("token_hash");
--> statement-breakpoint
SELECT tenancy.scope_to_subject('report_links');
