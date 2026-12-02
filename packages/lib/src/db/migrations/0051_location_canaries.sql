CREATE TYPE "public"."canary_status" AS ENUM('pending', 'complete', 'failed');--> statement-breakpoint
CREATE TYPE "public"."canary_verdict" AS ENUM('pass', 'fail', 'unjudged');--> statement-breakpoint
CREATE TABLE "canary_route_weeks" (
	"model" text NOT NULL,
	"provider" text NOT NULL,
	"week_start" date NOT NULL,
	"checks" integer NOT NULL,
	"judged" integer NOT NULL,
	"passed" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canary_route_weeks_pk" PRIMARY KEY("model","provider","week_start"),
	CONSTRAINT "canary_route_weeks_counts_check" CHECK (0 <= "canary_route_weeks"."passed" AND "canary_route_weeks"."passed" <= "canary_route_weeks"."judged" AND "canary_route_weeks"."judged" <= "canary_route_weeks"."checks")
);
--> statement-breakpoint
ALTER TABLE "canary_route_weeks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "location_canaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" text NOT NULL,
	"area_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"model" text NOT NULL,
	"provider" text NOT NULL,
	"web_search_enabled" boolean NOT NULL,
	"version" text,
	"fidelity_tier" "fidelity_tier" NOT NULL,
	"point_id" uuid NOT NULL,
	"location" jsonb NOT NULL,
	"radius_meters" integer NOT NULL,
	"local_prompt" text NOT NULL,
	"probe_prompt" text,
	"local_asked_at" timestamp with time zone,
	"local_answer" text,
	"local_cards" jsonb,
	"probe_asked_at" timestamp with time zone,
	"probe_answer" text,
	"estimated_cost_usd" numeric(12, 6),
	"cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"status" "canary_status" DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"last_error" text,
	"city_match" boolean,
	"businesses_named" smallint,
	"businesses_placed" smallint,
	"median_miles" double precision,
	"verdict" "canary_verdict",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "location_canaries_week_start_check" CHECK (extract(isodow FROM "location_canaries"."week_start") = 1),
	CONSTRAINT "location_canaries_radius_check" CHECK ("location_canaries"."radius_meters" > 0),
	CONSTRAINT "location_canaries_settled_check" CHECK (("location_canaries"."status" = 'pending') = ("location_canaries"."completed_at" IS NULL)),
	CONSTRAINT "location_canaries_verdict_check" CHECK (("location_canaries"."status" = 'complete') = ("location_canaries"."verdict" IS NOT NULL)),
	CONSTRAINT "location_canaries_probe_check" CHECK ("location_canaries"."probe_prompt" IS NOT NULL OR ("location_canaries"."probe_asked_at" IS NULL AND "location_canaries"."probe_answer" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "location_canaries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "location_canaries" ADD CONSTRAINT "location_canaries_subject_id_brands_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "location_canaries_subject_id_idx" ON "location_canaries" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "location_canaries_route_week_idx" ON "location_canaries" USING btree ("model","provider","week_start");--> statement-breakpoint
CREATE INDEX "location_canaries_created_at_idx" ON "location_canaries" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "location_canaries_week_idx" ON "location_canaries" USING btree ("subject_id","area_id","model","provider","week_start");--> statement-breakpoint
SELECT tenancy.scope_to_subject('location_canaries');
--> statement-breakpoint
SELECT tenancy.restrict_to_agency('canary_route_weeks', 'Agency-wide pass rates of each route''s location canaries; holds no subject data.');
--> statement-breakpoint
-- The run planner reads route health in every subject's scope to pause degraded routes.
SELECT tenancy.share_with_subjects('canary_route_weeks', 'SELECT');
