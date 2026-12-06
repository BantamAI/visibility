import { brands, promptRuns, prompts } from "@workspace/lib/db/schema";
import type { RunLocation } from "@workspace/lib/providers";
import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	date,
	doublePrecision,
	foreignKey,
	index,
	integer,
	jsonb,
	numeric,
	pgEnum,
	pgTable,
	primaryKey,
	smallint,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

import type { FactClaim } from "./fact-accuracy/extract";
import type { PriceRange, WeeklyHours } from "./fact-accuracy/facts";
import type { CapReason, PriorityReason, ScoredTier, TierSubtotal } from "./site-audit/score";

export type Position = [lng: number, lat: number];
export type AreaPolygon =
	| { type: "Polygon"; coordinates: Position[][] }
	| { type: "MultiPolygon"; coordinates: Position[][][] };

export const subjectServiceAreas = pgTable(
	"subject_service_areas",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		name: text("name").notNull(),
		centerLat: doublePrecision("center_lat").notNull(),
		centerLng: doublePrecision("center_lng").notNull(),
		radiusMeters: integer("radius_meters").notNull(),
		polygon: jsonb("polygon").$type<AreaPolygon>(),
		isPrimary: boolean("is_primary").default(false).notNull(),
		timezone: text("timezone").notNull(),
		country: text("country").default("US").notNull(),
		gridSize: smallint("grid_size").default(3).notNull(),
		zipPointLimit: smallint("zip_point_limit").default(12).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("subject_service_areas_subject_id_idx").on(table.subjectId),
		unique("subject_service_areas_id_subject_id_key").on(table.id, table.subjectId),
		uniqueIndex("subject_service_areas_subject_id_name_idx").on(table.subjectId, table.name),
		uniqueIndex("subject_service_areas_one_primary_idx").on(table.subjectId).where(sql`${table.isPrimary}`),
		check("subject_service_areas_center_lat_check", sql`${table.centerLat} BETWEEN -90 AND 90`),
		check("subject_service_areas_center_lng_check", sql`${table.centerLng} BETWEEN -180 AND 180`),
		check("subject_service_areas_radius_check", sql`${table.radiusMeters} BETWEEN 100 AND 200000`),
		check("subject_service_areas_grid_size_check", sql`${table.gridSize} BETWEEN 3 AND 7`),
		check("subject_service_areas_zip_point_limit_check", sql`${table.zipPointLimit} BETWEEN 1 AND 50`),
	],
).enableRLS();

export const samplePointKind = pgEnum("sample_point_kind", ["centroid", "grid", "zip"]);
export type SamplePointKind = (typeof samplePointKind.enumValues)[number];

/**
 * Everything a provider needs to send a location is resolved when the point is
 * made, so adapters never geocode at run time. Points are deactivated rather than
 * deleted, since runs will reference them by id.
 */
export const samplePoints = pgTable(
	"sample_points",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id").notNull(),
		areaId: uuid("area_id").notNull(),
		kind: samplePointKind("kind").notNull(),
		label: text("label").notNull(),
		lat: doublePrecision("lat").notNull(),
		lng: doublePrecision("lng").notNull(),
		city: text("city"),
		region: text("region"),
		country: text("country").notNull(),
		postalCode: text("postal_code"),
		timezone: text("timezone").notNull(),
		googleCanonicalName: text("google_canonical_name"),
		active: boolean("active").default(true).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("sample_points_subject_id_idx").on(table.subjectId),
		uniqueIndex("sample_points_area_id_kind_label_idx").on(table.areaId, table.kind, table.label),
		// Ties each point to an area of the same subject.
		foreignKey({
			name: "sample_points_area_fk",
			columns: [table.areaId, table.subjectId],
			foreignColumns: [subjectServiceAreas.id, subjectServiceAreas.subjectId],
		}).onDelete("cascade"),
	],
).enableRLS();

/** Census gazetteer places (public domain), joined to Google's geotargets list at load time. */
export const refUsPlaces = pgTable(
	"ref_us_places",
	{
		geoid: text("geoid").primaryKey().notNull(),
		name: text("name").notNull(),
		state: text("state").notNull(),
		lat: doublePrecision("lat").notNull(),
		lng: doublePrecision("lng").notNull(),
		landAreaM2: bigint("land_area_m2", { mode: "number" }).notNull(),
		googleCanonicalName: text("google_canonical_name"),
		vintage: smallint("vintage").notNull(),
	},
	(table) => [index("ref_us_places_lat_lng_idx").on(table.lat, table.lng)],
).enableRLS();

/**
 * Census ZCTA gazetteer points (public domain) with 2020 Decennial Census population,
 * which the gazetteer lacks. ZCTAs approximate USPS ZIP codes.
 */
export const refUsZctas = pgTable(
	"ref_us_zctas",
	{
		zcta: text("zcta").primaryKey().notNull(),
		lat: doublePrecision("lat").notNull(),
		lng: doublePrecision("lng").notNull(),
		landAreaM2: bigint("land_area_m2", { mode: "number" }).notNull(),
		population: integer("population"),
		vintage: smallint("vintage").notNull(),
		populationVintage: smallint("population_vintage"),
	},
	(table) => [index("ref_us_zctas_lat_lng_idx").on(table.lat, table.lng)],
).enableRLS();

export const fidelityTier = pgEnum("fidelity_tier", ["T1", "T2", "T3", "T4", "T5"]);
export const locationMethod = pgEnum("location_method", [
	"geo_coordinate",
	"egress_city",
	"egress_region",
	"api_user_location",
	"prompt_only",
]);
export const runCostSource = pgEnum("run_cost_source", ["vendor", "estimate"]);

/**
 * Where a located run asked to come from and how faithfully it got there, one row per
 * run; brand-mode runs have none. Kept beside Elmo's `prompt_runs` rather than in it.
 * The trigger sets `subject_id` from the run. `requested_location` is a snapshot, so
 * `point_id` has no foreign key and outlives its point.
 */
export const runLocations = pgTable(
	"run_locations",
	{
		runId: uuid("run_id")
			.primaryKey()
			.references(() => promptRuns.id, { onDelete: "cascade" }),
		subjectId: text("subject_id").notNull(),
		pointId: uuid("point_id").notNull(),
		requestedLocation: jsonb("requested_location").$type<RunLocation>().notNull(),
		locationMethod: locationMethod("location_method").notNull(),
		fidelityTier: fidelityTier("fidelity_tier").notNull(),
		vendorReportedLocation: jsonb("vendor_reported_location").$type<Record<string, unknown>>(),
		vendorRunId: text("vendor_run_id"),
		costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
		costSource: runCostSource("cost_source"),
		/** The parser version its `answer_businesses` were derived with; null until they are. */
		businessesVersion: smallint("businesses_version"),
		/** What its `local_mentions` were derived from (see `localMentionsStamp`); null until they are. */
		localMentionsStamp: text("local_mentions_stamp"),
		/** The extraction version its `answer_named_businesses` were listed with; null until they are. */
		namedBusinessesVersion: smallint("named_businesses_version"),
		/** The extraction version its `answer_fact_claims` were listed with; null until they are. */
		factClaimsVersion: smallint("fact_claims_version"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("run_locations_subject_id_idx").on(table.subjectId),
		index("run_locations_businesses_version_idx").on(table.businessesVersion),
		check(
			"run_locations_method_matches_tier_check",
			sql`(${table.fidelityTier}, ${table.locationMethod}) IN (('T1', 'geo_coordinate'), ('T2', 'egress_city'), ('T3', 'egress_region'), ('T4', 'api_user_location'), ('T5', 'prompt_only'))`,
		),
		check("run_locations_cost_source_check", sql`(${table.costUsd} IS NULL) = (${table.costSource} IS NULL)`),
	],
).enableRLS();

export const cardPlacement = pgEnum("card_placement", ["answer", "local_pack"]);

/**
 * The business cards in a located run's answer, normalized across vendors and derived from
 * its `raw_output`, so a parser fix rebuilds them. The trigger sets `subject_id` from the run.
 */
export const answerBusinesses = pgTable(
	"answer_businesses",
	{
		runId: uuid("run_id")
			.references(() => promptRuns.id, { onDelete: "cascade" })
			.notNull(),
		subjectId: text("subject_id").notNull(),
		placement: cardPlacement("placement").notNull(),
		position: smallint("position").notNull(),
		name: text("name").notNull(),
		placeId: text("place_id"),
		cid: text("cid"),
		phone: text("phone"),
		address: text("address"),
		lat: doublePrecision("lat"),
		lng: doublePrecision("lng"),
		rating: doublePrecision("rating"),
		reviewCount: integer("review_count"),
		website: text("website"),
	},
	(table) => [
		primaryKey({ name: "answer_businesses_pk", columns: [table.runId, table.placement, table.position] }),
		index("answer_businesses_subject_id_idx").on(table.subjectId),
		check("answer_businesses_position_check", sql`${table.position} >= 1`),
	],
).enableRLS();

export type AnswerBusiness = typeof answerBusinesses.$inferSelect;

/** A subject's located-run schedule. The run planner refuses to enable one whose plan costs more than its budget. */
export const subjectRunSchedules = pgTable(
	"subject_run_schedules",
	{
		subjectId: text("subject_id")
			.primaryKey()
			.references(() => brands.id, { onDelete: "cascade" }),
		enabled: boolean("enabled").default(false).notNull(),
		monthlyBudgetUsd: numeric("monthly_budget_usd", { precision: 10, scale: 2, mode: "number" }),
		scanIntervalDays: smallint("scan_interval_days").default(7).notNull(),
		centroidIntervalDays: smallint("centroid_interval_days").default(7).notNull(),
		repeats: smallint("repeats").default(1).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("subject_run_schedules_subject_id_idx").on(table.subjectId),
		check("subject_run_schedules_budget_check", sql`${table.monthlyBudgetUsd} >= 0`),
		check(
			"subject_run_schedules_enabled_needs_budget_check",
			sql`NOT ${table.enabled} OR ${table.monthlyBudgetUsd} IS NOT NULL`,
		),
		check("subject_run_schedules_scan_interval_check", sql`${table.scanIntervalDays} BETWEEN 1 AND 31`),
		check("subject_run_schedules_centroid_interval_check", sql`${table.centroidIntervalDays} BETWEEN 1 AND 31`),
		check("subject_run_schedules_repeats_check", sql`${table.repeats} BETWEEN 1 AND 5`),
	],
).enableRLS();

/** A point the scan's route couldn't place: it takes the stand-in's results, or is a gap when there's none. */
export interface UncoveredScanPoint {
	pointId: string;
	label: string;
	lat: number;
	lng: number;
	reason: string;
	standInPointId: string | null;
}

export const factClaimKind = pgEnum("fact_claim_kind", [
	"hours",
	"phone",
	"service_area",
	"service",
	"licensed",
	"insured",
	"status",
	"price",
]);

export const subjectActionKind = pgEnum("subject_action_kind", [
	"opportunity",
	"citation_gap",
	"fact_mismatch",
	"site_fix",
]);
export type SubjectActionKind = (typeof subjectActionKind.enumValues)[number];

/**
 * Something staff did for a subject: an opportunity taken, a citation gap worked on, a wrong fact
 * corrected or a site audit fix made. `recheck_after_days` after `done_on`, its prompts run again on
 * the routes and points of their latest scans before it, and the report compares the two; a site
 * fix's pages are audited again too. `item_key` finds the item again on the page it came from.
 * `area_id`, `audit_id` and `recheck_audit_id` have no foreign key, so an action outlives them.
 */
export const subjectActions = pgTable(
	"subject_actions",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		kind: subjectActionKind("kind").notNull(),
		itemKey: text("item_key").notNull(),
		title: text("title").notNull(),
		/** The kind of a corrected fact, whose mismatches the report counts. */
		factKind: factClaimKind("fact_kind"),
		/** Only a citation gap's area; null re-checks every area. */
		areaId: uuid("area_id"),
		/** A site fix's audit, check and the pages it named there; empty for a problem with the whole site. */
		auditId: uuid("audit_id"),
		checkId: text("check_id"),
		pageUrls: text("page_urls").array(),
		/** The audit that checked a site fix again, once one was queued or found. */
		recheckAuditId: uuid("recheck_audit_id"),
		/** A site fix's are the prompts whose answers cite its pages, which may be none. */
		promptIds: uuid("prompt_ids").array().notNull(),
		note: text("note"),
		doneOn: date("done_on", { mode: "string" }).notNull(),
		recheckAfterDays: smallint("recheck_after_days").default(14).notNull(),
		markedBy: text("marked_by").notNull(),
		/** When its re-check scans started, or it was found to have nothing to re-run. */
		recheckStartedAt: timestamp("recheck_started_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("subject_actions_subject_id_idx").on(table.subjectId),
		index("subject_actions_recheck_due_idx")
			.on(table.doneOn, table.recheckAfterDays)
			.where(sql`${table.recheckStartedAt} IS NULL`),
		unique("subject_actions_id_subject_id_key").on(table.id, table.subjectId),
		check("subject_actions_fact_kind_check", sql`(${table.kind} = 'fact_mismatch') = (${table.factKind} IS NOT NULL)`),
		check("subject_actions_item_key_check", sql`btrim(${table.itemKey}) <> ''`),
		check("subject_actions_title_check", sql`btrim(${table.title}) <> ''`),
		// Written without 'site_fix', which can't be used in the transaction that adds it to the enum.
		check(
			"subject_actions_site_fix_check",
			sql`(${table.auditId} IS NULL) = (${table.checkId} IS NULL) AND (${table.auditId} IS NULL) = (${table.pageUrls} IS NULL) AND (${table.auditId} IS NOT NULL OR ${table.recheckAuditId} IS NULL)`,
		),
		check(
			"subject_actions_prompt_ids_check",
			sql`cardinality(${table.promptIds}) >= 1 OR ${table.auditId} IS NOT NULL`,
		),
		check("subject_actions_recheck_after_days_check", sql`${table.recheckAfterDays} BETWEEN 1 AND 90`),
	],
).enableRLS();

export type SubjectAction = typeof subjectActions.$inferSelect;

export const gridScanStatus = pgEnum("grid_scan_status", ["running", "complete"]);
export const gridScanRunStatus = pgEnum("grid_scan_run_status", ["pending", "answered", "failed"]);

/**
 * One prompt on one route across every active point of one kind in a service area.
 * `area_id` has no foreign key, so a scan outlives its area. A scan with an `action_id` is that
 * action's re-check, not part of the schedule. An action can't be deleted once it has one.
 */
export const gridScans = pgTable(
	"grid_scans",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		areaId: uuid("area_id").notNull(),
		promptId: uuid("prompt_id")
			.references(() => prompts.id, { onDelete: "cascade" })
			.notNull(),
		model: text("model").notNull(),
		provider: text("provider").notNull(),
		webSearchEnabled: boolean("web_search_enabled").notNull(),
		version: text("version"),
		fidelityTier: fidelityTier("fidelity_tier").notNull(),
		pointKind: samplePointKind("point_kind").notNull(),
		repeats: smallint("repeats").notNull(),
		uncovered: jsonb("uncovered").$type<UncoveredScanPoint[]>().default([]).notNull(),
		estimatedCostUsd: numeric("estimated_cost_usd", { precision: 12, scale: 6, mode: "number" }),
		status: gridScanStatus("status").default("running").notNull(),
		pointsPlanned: integer("points_planned").notNull(),
		pointsAnswered: integer("points_answered"),
		costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		completedAt: timestamp("completed_at", { withTimezone: true }),
		actionId: uuid("action_id"),
	},
	(table) => [
		index("grid_scans_subject_id_idx").on(table.subjectId, table.createdAt),
		index("grid_scans_action_id_idx").on(table.actionId).where(sql`${table.actionId} IS NOT NULL`),
		unique("grid_scans_id_subject_id_key").on(table.id, table.subjectId),
		// Ties a re-check to an action of the same subject.
		foreignKey({
			name: "grid_scans_action_fk",
			columns: [table.actionId, table.subjectId],
			foreignColumns: [subjectActions.id, subjectActions.subjectId],
		}),
		check("grid_scans_repeats_check", sql`${table.repeats} >= 1`),
		check("grid_scans_points_planned_check", sql`${table.pointsPlanned} >= 1`),
		check(
			"grid_scans_complete_check",
			sql`(${table.status} = 'complete') = (${table.completedAt} IS NOT NULL AND ${table.pointsAnswered} IS NOT NULL)`,
		),
	],
).enableRLS();

/**
 * One run of a scan: a point and a repeat. `location` is a snapshot of the point, so
 * `point_id` has no foreign key, and a failed run still has somewhere on the map.
 */
export const gridScanRuns = pgTable(
	"grid_scan_runs",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id").notNull(),
		scanId: uuid("scan_id").notNull(),
		pointId: uuid("point_id").notNull(),
		location: jsonb("location").$type<RunLocation>().notNull(),
		repeat: smallint("repeat").notNull(),
		status: gridScanRunStatus("status").default("pending").notNull(),
		attempts: smallint("attempts").default(0).notNull(),
		runId: uuid("run_id").references(() => promptRuns.id, { onDelete: "cascade" }),
		lastError: text("last_error"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("grid_scan_runs_subject_id_idx").on(table.subjectId),
		uniqueIndex("grid_scan_runs_scan_id_point_id_repeat_idx").on(table.scanId, table.pointId, table.repeat),
		uniqueIndex("grid_scan_runs_run_id_idx").on(table.runId),
		// Ties each run to a scan of the same subject.
		foreignKey({
			name: "grid_scan_runs_scan_fk",
			columns: [table.scanId, table.subjectId],
			foreignColumns: [gridScans.id, gridScans.subjectId],
		}).onDelete("cascade"),
		check("grid_scan_runs_answered_check", sql`(${table.status} = 'answered') = (${table.runId} IS NOT NULL)`),
	],
).enableRLS();

export type ServiceArea = typeof subjectServiceAreas.$inferSelect;
export type SamplePoint = typeof samplePoints.$inferSelect;
export type RefUsPlace = typeof refUsPlaces.$inferSelect;
export type RefUsZcta = typeof refUsZctas.$inferSelect;
export type RunLocationRecord = typeof runLocations.$inferInsert;
export type RunSchedule = typeof subjectRunSchedules.$inferSelect;
export type GridScan = typeof gridScans.$inferSelect;
export type GridScanRun = typeof gridScanRuns.$inferSelect;

/**
 * A vendor whose day's spend ran past twice its plan. It runs nothing until agency staff
 * resume it, and spend before the resume no longer counts against it that day.
 */
export const vendorSpendStops = pgTable(
	"vendor_spend_stops",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		provider: text("provider").notNull(),
		spendUsd: numeric("spend_usd", { precision: 12, scale: 6, mode: "number" }).notNull(),
		planUsd: numeric("plan_usd", { precision: 12, scale: 6, mode: "number" }).notNull(),
		stoppedAt: timestamp("stopped_at", { withTimezone: true }).defaultNow().notNull(),
		resumedAt: timestamp("resumed_at", { withTimezone: true }),
		resumedBy: text("resumed_by"),
	},
	(table) => [
		uniqueIndex("vendor_spend_stops_active_provider_idx").on(table.provider).where(sql`${table.resumedAt} IS NULL`),
		index("vendor_spend_stops_provider_resumed_at_idx").on(table.provider, table.resumedAt),
		check("vendor_spend_stops_resumed_check", sql`(${table.resumedAt} IS NULL) = (${table.resumedBy} IS NULL)`),
	],
).enableRLS();

export type VendorSpendStop = typeof vendorSpendStops.$inferSelect;

export const canaryStatus = pgEnum("canary_status", ["pending", "complete", "failed"]);
export const canaryVerdict = pgEnum("canary_verdict", ["pass", "fail", "unjudged"]);
export type CanaryVerdict = (typeof canaryVerdict.enumValues)[number];

/** A business card the vendor placed on the map itself. */
export interface CanaryCard {
	name: string;
	latitude: number;
	longitude: number;
}

/**
 * One week's location canary for one route in one service area: a local-intent prompt, plus "what
 * city am I in?" where the surface takes it, asked from the area's central city. `area_id` and
 * `point_id` have no foreign keys, so a canary outlives its area. Coordinates Google gives for the
 * businesses an answer names only go into `median_miles`; they're never stored.
 */
export const locationCanaries = pgTable(
	"location_canaries",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		areaId: uuid("area_id").notNull(),
		/** The Monday (UTC) of the week it belongs to. */
		weekStart: date("week_start", { mode: "string" }).notNull(),
		model: text("model").notNull(),
		provider: text("provider").notNull(),
		webSearchEnabled: boolean("web_search_enabled").notNull(),
		version: text("version"),
		fidelityTier: fidelityTier("fidelity_tier").notNull(),
		pointId: uuid("point_id").notNull(),
		location: jsonb("location").$type<RunLocation>().notNull(),
		radiusMeters: integer("radius_meters").notNull(),
		localPrompt: text("local_prompt").notNull(),
		probePrompt: text("probe_prompt"),
		localAskedAt: timestamp("local_asked_at", { withTimezone: true }),
		localAnswer: text("local_answer"),
		localCards: jsonb("local_cards").$type<CanaryCard[]>(),
		probeAskedAt: timestamp("probe_asked_at", { withTimezone: true }),
		probeAnswer: text("probe_answer"),
		estimatedCostUsd: numeric("estimated_cost_usd", { precision: 12, scale: 6, mode: "number" }),
		/** Its runs and Places lookups so far. */
		costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }).default(0).notNull(),
		status: canaryStatus("status").default("pending").notNull(),
		attempts: smallint("attempts").default(0).notNull(),
		lastError: text("last_error"),
		/** Null when there was no probe, or its answer names no city. */
		cityMatch: boolean("city_match"),
		businessesNamed: smallint("businesses_named"),
		businessesPlaced: smallint("businesses_placed"),
		medianMiles: doublePrecision("median_miles"),
		verdict: canaryVerdict("verdict"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		completedAt: timestamp("completed_at", { withTimezone: true }),
	},
	(table) => [
		index("location_canaries_subject_id_idx").on(table.subjectId),
		index("location_canaries_route_week_idx").on(table.model, table.provider, table.weekStart),
		index("location_canaries_created_at_idx").on(table.createdAt),
		uniqueIndex("location_canaries_week_idx").on(
			table.subjectId,
			table.areaId,
			table.model,
			table.provider,
			table.weekStart,
		),
		check("location_canaries_week_start_check", sql`extract(isodow FROM ${table.weekStart}) = 1`),
		check("location_canaries_radius_check", sql`${table.radiusMeters} > 0`),
		check("location_canaries_settled_check", sql`(${table.status} = 'pending') = (${table.completedAt} IS NULL)`),
		check("location_canaries_verdict_check", sql`(${table.status} = 'complete') = (${table.verdict} IS NOT NULL)`),
		check(
			"location_canaries_probe_check",
			sql`${table.probePrompt} IS NOT NULL OR (${table.probeAskedAt} IS NULL AND ${table.probeAnswer} IS NULL)`,
		),
	],
).enableRLS();

export type LocationCanary = typeof locationCanaries.$inferSelect;

/**
 * Each route's canaries for a week across every subject: how many ran, how many could be judged and
 * how many passed. Agency-wide, so the run planner can read it in any subject's scope.
 */
export const canaryRouteWeeks = pgTable(
	"canary_route_weeks",
	{
		model: text("model").notNull(),
		provider: text("provider").notNull(),
		weekStart: date("week_start", { mode: "string" }).notNull(),
		checks: integer("checks").notNull(),
		judged: integer("judged").notNull(),
		passed: integer("passed").notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ name: "canary_route_weeks_pk", columns: [table.model, table.provider, table.weekStart] }),
		check(
			"canary_route_weeks_counts_check",
			sql`0 <= ${table.passed} AND ${table.passed} <= ${table.judged} AND ${table.judged} <= ${table.checks}`,
		),
	],
).enableRLS();

export type CanaryRouteWeek = typeof canaryRouteWeeks.$inferSelect;

/**
 * The Place ID a subject (no `competitor_name`) or one of its tracked competitors is anchored on,
 * as staff confirmed it. Elmo replaces a brand's competitor rows on every save, so competitors are
 * matched by name, case-insensitively. Google lets Place IDs be kept indefinitely; nothing else
 * from Google is stored here, and the CID is read from the place's Maps link.
 */
export const placeAnchors = pgTable(
	"place_anchors",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		competitorName: text("competitor_name"),
		placeId: text("place_id").notNull(),
		cid: text("cid"),
		/** What found it, re-run when Google retires the ID. */
		searchQuery: text("search_query").notNull(),
		confirmedBy: text("confirmed_by").notNull(),
		confirmedAt: timestamp("confirmed_at", { withTimezone: true }).defaultNow().notNull(),
		/** When Google last said the ID is current. */
		checkedAt: timestamp("checked_at", { withTimezone: true }).defaultNow().notNull(),
		/** When Google said the ID no longer exists; it needs confirming again. */
		obsoleteAt: timestamp("obsolete_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("place_anchors_subject_id_idx").on(table.subjectId),
		uniqueIndex("place_anchors_subject_idx").on(table.subjectId).where(sql`${table.competitorName} IS NULL`),
		uniqueIndex("place_anchors_competitor_idx")
			.on(table.subjectId, sql`lower(${table.competitorName})`)
			.where(sql`${table.competitorName} IS NOT NULL`),
		index("place_anchors_checked_at_idx").on(table.checkedAt),
		check(
			"place_anchors_competitor_name_check",
			sql`${table.competitorName} IS NULL OR btrim(${table.competitorName}) <> ''`,
		),
	],
).enableRLS();

export type PlaceAnchor = typeof placeAnchors.$inferSelect;

/**
 * The phone and address of the subject (no `competitor_name`) or one of its tracked competitors,
 * as staff entered them or the facts sync filled them, never copied from a cached Google response.
 * Keyed like `place_anchors`: competitors by name, case-insensitively.
 */
export const businessContacts = pgTable(
	"business_contacts",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		competitorName: text("competitor_name"),
		/** E.164. */
		phone: text("phone"),
		address: text("address"),
		updatedBy: text("updated_by").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("business_contacts_subject_id_idx").on(table.subjectId),
		uniqueIndex("business_contacts_subject_idx").on(table.subjectId).where(sql`${table.competitorName} IS NULL`),
		uniqueIndex("business_contacts_competitor_idx")
			.on(table.subjectId, sql`lower(${table.competitorName})`)
			.where(sql`${table.competitorName} IS NOT NULL`),
		check(
			"business_contacts_competitor_name_check",
			sql`${table.competitorName} IS NULL OR btrim(${table.competitorName}) <> ''`,
		),
		check("business_contacts_phone_check", sql`${table.phone} ~ '^\\+[0-9]{8,15}$'`),
		check("business_contacts_address_check", sql`${table.address} IS NULL OR btrim(${table.address}) <> ''`),
	],
).enableRLS();

export type BusinessContact = typeof businessContacts.$inferSelect;

export const localMatchMethod = pgEnum("local_match_method", [
	"place_id",
	"cid",
	"phone",
	"url",
	"text+jev",
	"resolved",
]);
export type LocalMatchMethod = (typeof localMatchMethod.enumValues)[number];

/**
 * Why a row needs a person's eye: `unresolved`, counted on the judge's word alone; `doubtful`, a name
 * the judge couldn't rule out, uncounted; `other_listing`, counted for a card of the same name nearby
 * that isn't the anchored listing; `namesake_card`, uncounted for a card of a namesake elsewhere;
 * `namesake_place`, uncounted because Google places the name the answer gives only outside the areas.
 */
export const localMentionReview = pgEnum("local_mention_review", [
	"unresolved",
	"doubtful",
	"other_listing",
	"namesake_card",
	"namesake_place",
]);
export type LocalMentionReview = (typeof localMentionReview.enumValues)[number];

/**
 * How a located run's answer names the subject (no `competitor_name`) and each tracked competitor:
 * one row per business it names or shows a card for, derived from the run's cards and the mention
 * judge's assessments, so it's rebuilt whenever either changes. The trigger sets `subject_id`.
 */
export const localMentions = pgTable(
	"local_mentions",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		runId: uuid("run_id")
			.references(() => promptRuns.id, { onDelete: "cascade" })
			.notNull(),
		subjectId: text("subject_id").notNull(),
		competitorName: text("competitor_name"),
		/** Whether it counts as a mention of this business; false keeps a namesake for review and evaluation. */
		counted: boolean("counted").notNull(),
		method: localMatchMethod("method").notNull(),
		confidence: doublePrecision("confidence").notNull(),
		review: localMentionReview("review"),
		/** The card that matched, for a structured match. */
		cardPlacement: cardPlacement("card_placement"),
		cardPosition: smallint("card_position"),
	},
	(table) => [
		index("local_mentions_subject_id_idx").on(table.subjectId),
		uniqueIndex("local_mentions_run_subject_idx").on(table.runId).where(sql`${table.competitorName} IS NULL`),
		uniqueIndex("local_mentions_run_competitor_idx")
			.on(table.runId, sql`lower(${table.competitorName})`)
			.where(sql`${table.competitorName} IS NOT NULL`),
		check("local_mentions_confidence_check", sql`${table.confidence} BETWEEN 0 AND 1`),
		check("local_mentions_card_check", sql`(${table.cardPlacement} IS NULL) = (${table.cardPosition} IS NULL)`),
	],
).enableRLS();

export type LocalMention = typeof localMentions.$inferSelect;

/**
 * The businesses a located run's answer text names, as an LLM lists them, in the order named. Derived
 * from the run's text, so a new extraction version lists them again. The trigger sets `subject_id`.
 * `name_key` joins a name to its `place_resolutions`.
 */
export const answerNamedBusinesses = pgTable(
	"answer_named_businesses",
	{
		runId: uuid("run_id")
			.references(() => promptRuns.id, { onDelete: "cascade" })
			.notNull(),
		subjectId: text("subject_id").notNull(),
		position: smallint("position").notNull(),
		name: text("name").notNull(),
		nameKey: text("name_key").notNull(),
		/** E.164, as the answer gives it. */
		phone: text("phone"),
		/** Where the answer places it: a street address, or the city it lists it in. */
		address: text("address"),
		website: text("website"),
	},
	(table) => [
		primaryKey({ name: "answer_named_businesses_pk", columns: [table.runId, table.position] }),
		index("answer_named_businesses_subject_id_name_key_idx").on(table.subjectId, table.nameKey),
		check("answer_named_businesses_position_check", sql`${table.position} >= 1`),
		check("answer_named_businesses_name_key_check", sql`btrim(${table.nameKey}) <> ''`),
		check("answer_named_businesses_phone_check", sql`${table.phone} ~ '^\\+[0-9]{8,15}$'`),
	],
).enableRLS();

export type AnswerNamedBusiness = typeof answerNamedBusinesses.$inferSelect;

/**
 * `matched`: a listing of that name (and phone, if the answer gave one) in or near the subject's areas;
 * `elsewhere`: listings of that name only outside them; `none`: no listing of that name.
 */
export const placeResolution = pgEnum("place_resolution", ["matched", "elsewhere", "none"]);
export type PlaceResolution = (typeof placeResolution.enumValues)[number];

/**
 * What Places Text Search found for a name an answer gives, with the phone and address it gives, near
 * the subject's areas, so each is looked up once rather than once per answer. Google lets Place IDs
 * be kept indefinitely; nothing else from the response is stored. The address is the answer's.
 */
export const placeResolutions = pgTable(
	"place_resolutions",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		nameKey: text("name_key").notNull(),
		/** E.164; null when the answer gave none. */
		phone: text("phone"),
		address: text("address"),
		resolution: placeResolution("resolution").notNull(),
		placeId: text("place_id"),
		cid: text("cid"),
		searchQuery: text("search_query").notNull(),
		resolvedAt: timestamp("resolved_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("place_resolutions_subject_id_idx").on(table.subjectId),
		uniqueIndex("place_resolutions_subject_name_idx").on(
			table.subjectId,
			table.nameKey,
			sql`coalesce(${table.phone}, '')`,
			sql`coalesce(${table.address}, '')`,
		),
		check("place_resolutions_matched_check", sql`(${table.resolution} = 'matched') = (${table.placeId} IS NOT NULL)`),
		check("place_resolutions_phone_check", sql`${table.phone} ~ '^\\+[0-9]{8,15}$'`),
	],
).enableRLS();

export type PlaceResolutionRecord = typeof placeResolutions.$inferSelect;

/**
 * What a subject sells, such as "plumber" or "water heater repair". Competitors are seeded by
 * searching Google for each service in each area, and a prompt tagged `service:<name>` counts
 * toward that service.
 */
export const subjectServices = pgTable(
	"subject_services",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		name: text("name").notNull(),
		/** Specific jobs people ask for under this service, such as "water heater replacement". */
		jobs: text("jobs").array().notNull().default([]),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("subject_services_subject_id_idx").on(table.subjectId),
		unique("subject_services_id_subject_id_key").on(table.id, table.subjectId),
		uniqueIndex("subject_services_subject_name_idx").on(table.subjectId, sql`lower(${table.name})`),
		check("subject_services_name_check", sql`btrim(${table.name}) <> '' AND ${table.name} = btrim(${table.name})`),
	],
).enableRLS();

export type SubjectService = typeof subjectServices.$inferSelect;

/** How a subject's competitors are discovered; a subject without a row uses the defaults. */
export const competitorDiscoverySettings = pgTable(
	"competitor_discovery_settings",
	{
		subjectId: text("subject_id")
			.primaryKey()
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		/** Runs of one service in one area that must name a business before it's tracked. */
		minRuns: smallint("min_runs").notNull(),
		/** Automatic competitors tracked per area, besides pinned ones. */
		perArea: smallint("per_area").notNull(),
		/** How far back runs count. */
		windowDays: smallint("window_days").notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		check("competitor_discovery_settings_min_runs_check", sql`${table.minRuns} BETWEEN 1 AND 100`),
		check("competitor_discovery_settings_per_area_check", sql`${table.perArea} BETWEEN 1 AND 50`),
		check("competitor_discovery_settings_window_days_check", sql`${table.windowDays} BETWEEN 7 AND 365`),
	],
).enableRLS();

/** One Places search for a service in an area, so each pair is searched once. */
export const competitorSeedSearches = pgTable(
	"competitor_seed_searches",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id").notNull(),
		areaId: uuid("area_id").notNull(),
		serviceId: uuid("service_id").notNull(),
		searchQuery: text("search_query").notNull(),
		/** Listings kept from the search: near the area, and not the subject. */
		found: smallint("found").notNull(),
		searchedAt: timestamp("searched_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("competitor_seed_searches_subject_id_idx").on(table.subjectId),
		uniqueIndex("competitor_seed_searches_area_service_idx").on(table.areaId, table.serviceId),
		foreignKey({
			name: "competitor_seed_searches_area_fk",
			columns: [table.areaId, table.subjectId],
			foreignColumns: [subjectServiceAreas.id, subjectServiceAreas.subjectId],
		}).onDelete("cascade"),
		foreignKey({
			name: "competitor_seed_searches_service_fk",
			columns: [table.serviceId, table.subjectId],
			foreignColumns: [subjectServices.id, subjectServices.subjectId],
		}).onDelete("cascade"),
	],
).enableRLS();

/** `auto`: tracked while it ranks among the area's top; `pinned`: always tracked; `ignored`: never. */
export const areaCompetitorStatus = pgEnum("area_competitor_status", ["auto", "pinned", "ignored"]);
export type AreaCompetitorStatus = (typeof areaCompetitorStatus.enumValues)[number];

/**
 * A business that competes with the subject in one of its areas, by Place ID: found by seeding from
 * Places or named in the area's answers. Tracked ones are kept in Elmo's `competitors` under `name`,
 * so the judge looks for them; reports read which areas each is tracked in from here.
 */
export const areaCompetitors = pgTable(
	"area_competitors",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id").notNull(),
		areaId: uuid("area_id").notNull(),
		placeId: text("place_id").notNull(),
		cid: text("cid"),
		/** Set when the row is made and kept, since Elmo's competitors and anchors are keyed by it. */
		name: text("name").notNull(),
		/** Other names the area's answers give it, most often first. */
		aliases: text("aliases").array().notNull().default([]),
		website: text("website"),
		status: areaCompetitorStatus("status").default("auto").notNull(),
		statusBy: text("status_by"),
		statusAt: timestamp("status_at", { withTimezone: true }),
		/** Its place in Google's results for the best-ranked service it was seeded for; null when not seeded. */
		seedRank: smallint("seed_rank"),
		/** Distinct runs in the area, within the window, that name it. */
		answerRuns: integer("answer_runs").default(0).notNull(),
		/** The services it was seeded for or named in runs of. */
		services: text("services").array().notNull().default([]),
		tracked: boolean("tracked").default(false).notNull(),
		/** Discovery added Elmo's competitor of this name, so it removes it once no area tracks it. */
		ownsCompetitor: boolean("owns_competitor").default(false).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index("area_competitors_subject_id_idx").on(table.subjectId),
		uniqueIndex("area_competitors_area_place_idx").on(table.areaId, table.placeId),
		foreignKey({
			name: "area_competitors_area_fk",
			columns: [table.areaId, table.subjectId],
			foreignColumns: [subjectServiceAreas.id, subjectServiceAreas.subjectId],
		}).onDelete("cascade"),
		check("area_competitors_name_check", sql`btrim(${table.name}) <> ''`),
		check("area_competitors_answer_runs_check", sql`${table.answerRuns} >= 0`),
		check("area_competitors_status_check", sql`(${table.status} = 'auto') = (${table.statusBy} IS NULL)`),
	],
).enableRLS();

export type AreaCompetitor = typeof areaCompetitors.$inferSelect;

/**
 * News sites the agency counts as local news, grouped by the metro they cover. A domain
 * here is local news wherever it's cited, so one listed for any metro counts for every subject.
 */
export const localNewsSources = pgTable(
	"local_news_sources",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		metro: text("metro").notNull(),
		domain: text("domain").notNull(),
		/** Null for rows from the seed list. */
		addedBy: text("added_by"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("local_news_sources_metro_domain_idx").on(sql`lower(${table.metro})`, table.domain),
		index("local_news_sources_domain_idx").on(table.domain),
		check(
			"local_news_sources_metro_check",
			sql`btrim(${table.metro}) <> '' AND ${table.metro} = btrim(${table.metro})`,
		),
		check(
			"local_news_sources_domain_check",
			sql`${table.domain} <> '' AND ${table.domain} = lower(btrim(${table.domain}))`,
		),
	],
).enableRLS();

export type LocalNewsSource = typeof localNewsSources.$inferSelect;

export const operatingStatus = pgEnum("operating_status", ["operating", "temporarily_closed", "permanently_closed"]);

/**
 * The subject's facts as staff entered them, beyond its contact (`business_contacts`), service areas
 * and services, which have their own tables. A linked client's facts API record takes precedence.
 * Null is a fact nobody has given.
 */
export const subjectFacts = pgTable("subject_facts", {
	subjectId: text("subject_id")
		.primaryKey()
		.references(() => brands.id, { onDelete: "cascade" }),
	hours: jsonb("hours").$type<WeeklyHours>(),
	emergency24h: boolean("emergency_24h"),
	/** E.164, beside the contact's phone: tracking and other lines the business publishes. */
	otherPhones: text("other_phones").array().notNull().default([]),
	licensed: boolean("licensed"),
	licenseNumbers: text("license_numbers").array().notNull().default([]),
	insured: boolean("insured"),
	status: operatingStatus("status"),
	/** Beside the subject's services and their jobs. */
	otherServices: text("other_services").array().notNull().default([]),
	servicesNotOffered: text("services_not_offered").array().notNull().default([]),
	prices: jsonb("prices").$type<PriceRange[]>().notNull().default([]),
	updatedBy: text("updated_by").notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true })
		.defaultNow()
		.$onUpdate(() => new Date())
		.notNull(),
}).enableRLS();

export type SubjectFactsRecord = typeof subjectFacts.$inferSelect;

/**
 * The claims a located run's branded answer makes about the subject, as an LLM lists them, checked
 * against the subject's facts when they're read, so a fact entered later applies to past answers.
 * Derived from the run's text, so a new extraction version lists them again. The trigger sets
 * `subject_id`.
 */
export const answerFactClaims = pgTable(
	"answer_fact_claims",
	{
		runId: uuid("run_id")
			.references(() => promptRuns.id, { onDelete: "cascade" })
			.notNull(),
		subjectId: text("subject_id").notNull(),
		position: smallint("position").notNull(),
		kind: factClaimKind("kind").notNull(),
		passage: text("passage").notNull(),
		sourceUrl: text("source_url"),
		claim: jsonb("claim").$type<FactClaim>().notNull(),
	},
	(table) => [
		primaryKey({ name: "answer_fact_claims_pk", columns: [table.runId, table.position] }),
		index("answer_fact_claims_subject_id_idx").on(table.subjectId),
		check("answer_fact_claims_position_check", sql`${table.position} >= 1`),
		check("answer_fact_claims_kind_check", sql`${table.claim}->>'kind' = ${table.kind}::text`),
	],
).enableRLS();

export type AnswerFactClaim = typeof answerFactClaims.$inferSelect;

export const reportLinkKind = pgEnum("report_link_kind", ["client", "prospect"]);
export type ReportLinkKind = (typeof reportLinkKind.enumValues)[number];

/**
 * A public link to a subject's local report. Only the token's SHA-256 is kept, so a link can be
 * copied once, when it's made. Revoking it stops it working; the row stays as the record of who
 * was sent what.
 */
export const reportLinks = pgTable(
	"report_links",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		kind: reportLinkKind("kind").notNull(),
		tokenHash: text("token_hash").notNull(),
		label: text("label").notNull(),
		/** The report covers this many days up to the day it's opened. */
		lookbackDays: smallint("lookback_days").default(30).notNull(),
		createdBy: text("created_by").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		revokedAt: timestamp("revoked_at", { withTimezone: true }),
		revokedBy: text("revoked_by"),
		views: integer("views").default(0).notNull(),
		lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
	},
	(table) => [
		index("report_links_subject_id_idx").on(table.subjectId),
		uniqueIndex("report_links_token_hash_idx").on(table.tokenHash),
		check("report_links_token_hash_check", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
		check("report_links_label_check", sql`btrim(${table.label}) <> ''`),
		check("report_links_lookback_days_check", sql`${table.lookbackDays} BETWEEN 7 AND 365`),
		check("report_links_revoked_check", sql`(${table.revokedAt} IS NULL) = (${table.revokedBy} IS NULL)`),
	],
).enableRLS();

export type ReportLink = typeof reportLinks.$inferSelect;

export const siteAuditFlow = pgEnum("site_audit_flow", ["quick", "full"]);
export const siteAuditStatus = pgEnum("site_audit_status", ["queued", "running", "complete", "failed", "cancelled"]);
export type SiteAuditStatus = (typeof siteAuditStatus.enumValues)[number];
export const siteAuditTrigger = pgEnum("site_audit_trigger", ["manual", "schedule", "recheck"]);
export type SiteAuditTrigger = (typeof siteAuditTrigger.enumValues)[number];
export const siteAuditCheckStatus = pgEnum("site_audit_check_status", ["pass", "warn", "fail", "info", "not_checked"]);

/** What a re-check audit looks at: the fix's pages, after the homepage, in place of the sample, and the check it re-runs. */
export interface SiteAuditFocus {
	pages: string[];
	checkId: string;
}

export interface SiteAuditCap {
	reasons: CapReason[];
	checks: string[];
}

/**
 * One readiness audit of a subject's site. `catalog_version` is the catalog its checks ran under;
 * `scored_version` is the one its score was last derived with, so a newer catalog can re-score it
 * from the stored results.
 */
export const siteAudits = pgTable(
	"site_audits",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		flow: siteAuditFlow("flow").notNull(),
		status: siteAuditStatus("status").default("queued").notNull(),
		trigger: siteAuditTrigger("trigger").notNull(),
		requestedBy: text("requested_by"),
		website: text("website").notNull(),
		/** Only a re-check of a site fix's pages, which is kept out of the subject's audit history. */
		focus: jsonb("focus").$type<SiteAuditFocus>(),
		catalogVersion: integer("catalog_version").notNull(),
		requestsLimit: integer("requests_limit").notNull(),
		requestsUsed: integer("requests_used").default(0).notNull(),
		pagesPlanned: integer("pages_planned").notNull(),
		pagesAudited: integer("pages_audited").default(0).notNull(),
		/** The site refused the audit, so its unchecked results count as failures. */
		blocked: boolean("blocked").default(false).notNull(),
		blockedReason: text("blocked_reason"),
		score: smallint("score"),
		checkedShare: doublePrecision("checked_share"),
		tierSubtotals: jsonb("tier_subtotals").$type<Record<ScoredTier, TierSubtotal>>(),
		cap: jsonb("cap").$type<SiteAuditCap>(),
		scoredVersion: integer("scored_version"),
		/** LLM and vendor calls the audit paid for, also recorded as usage events. */
		costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }).default(0).notNull(),
		error: text("error"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		startedAt: timestamp("started_at", { withTimezone: true }),
		completedAt: timestamp("completed_at", { withTimezone: true }),
		/** When a job last worked on the audit; one that stays silent too long lost its job. */
		heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
		/** A full audit runs as a chain of jobs; the one working on it holds it until then. */
		leasedUntil: timestamp("leased_until", { withTimezone: true }),
	},
	(table) => [
		index("site_audits_subject_id_idx").on(table.subjectId),
		index("site_audits_subject_created_idx").on(table.subjectId, table.createdAt),
		unique("site_audits_id_subject_id_key").on(table.id, table.subjectId),
		uniqueIndex("site_audits_one_active_idx").on(table.subjectId).where(sql`${table.status} IN ('queued', 'running')`),
		check("site_audits_website_check", sql`btrim(${table.website}) <> ''`),
		check("site_audits_blocked_reason_check", sql`${table.blocked} OR ${table.blockedReason} IS NULL`),
		check(
			"site_audits_requests_check",
			sql`${table.requestsLimit} > 0 AND ${table.requestsUsed} BETWEEN 0 AND ${table.requestsLimit}`,
		),
		check(
			"site_audits_pages_check",
			sql`${table.pagesPlanned} > 0 AND ${table.pagesAudited} BETWEEN 0 AND ${table.pagesPlanned}`,
		),
		check("site_audits_score_check", sql`${table.score} BETWEEN 0 AND 100`),
		check("site_audits_checked_share_check", sql`${table.checkedShare} BETWEEN 0 AND 1`),
		check(
			"site_audits_started_check",
			sql`${table.status} NOT IN ('running', 'complete') OR ${table.startedAt} IS NOT NULL`,
		),
		check(
			"site_audits_settled_check",
			sql`(${table.status} IN ('queued', 'running')) = (${table.completedAt} IS NULL)`,
		),
		check(
			"site_audits_scored_check",
			sql`(${table.status} = 'complete') = (${table.scoredVersion} IS NOT NULL AND ${table.checkedShare} IS NOT NULL AND ${table.tierSubtotals} IS NOT NULL)`,
		),
		check("site_audits_error_check", sql`(${table.status} = 'failed') = (${table.error} IS NOT NULL)`),
	],
).enableRLS();

export type SiteAudit = typeof siteAudits.$inferSelect;

/**
 * A page an audit fetched. Its content is never kept: only hashes, fingerprints and the links and
 * canonical the site-wide checks read once the crawl is done.
 */
export const siteAuditPages = pgTable(
	"site_audit_pages",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		auditId: uuid("audit_id").notNull(),
		url: text("url").notNull(),
		/** Where redirects ended; null when the page wasn't fetched. */
		finalUrl: text("final_url"),
		httpStatus: smallint("http_status"),
		priority: text("priority").array().$type<PriorityReason[]>().default(sql`'{}'::text[]`).notNull(),
		/** SHA-256 of the response body, to tell when a page changed between audits. */
		contentHash: text("content_hash"),
		fetchedAt: timestamp("fetched_at", { withTimezone: true }),
		/** The rest are null for a page that didn't answer with HTML. See `page-signals.ts`. */
		canonicalUrl: text("canonical_url"),
		indexable: boolean("indexable"),
		links: text("links").array(),
		textHash: text("text_hash"),
		textSignature: integer("text_signature").array(),
		layoutSignature: integer("layout_signature").array(),
		placeTerms: text("place_terms").array(),
		placeSignature: integer("place_signature").array(),
		/** The first page of the template this page shares with others; null when it shares none. */
		templateUrl: text("template_url"),
	},
	(table) => [
		index("site_audit_pages_subject_id_idx").on(table.subjectId),
		unique("site_audit_pages_audit_url_key").on(table.auditId, table.url),
		unique("site_audit_pages_id_audit_subject_key").on(table.id, table.auditId, table.subjectId),
		foreignKey({
			name: "site_audit_pages_audit_fk",
			columns: [table.auditId, table.subjectId],
			foreignColumns: [siteAudits.id, siteAudits.subjectId],
		}).onDelete("cascade"),
		check(
			"site_audit_pages_priority_check",
			sql`${table.priority} <@ ARRAY['homepage', 'cited', 'losing-service', 'search-console']::text[]`,
		),
		check("site_audit_pages_content_hash_check", sql`${table.contentHash} ~ '^[0-9a-f]{64}$'`),
		check("site_audit_pages_text_hash_check", sql`${table.textHash} ~ '^[0-9a-f]{64}$'`),
		check("site_audit_pages_fetched_check", sql`(${table.httpStatus} IS NULL) = (${table.fetchedAt} IS NULL)`),
	],
).enableRLS();

export type SiteAuditPage = typeof siteAuditPages.$inferSelect;

/** One rubric group's verdict on a page, from the LLM judge. */
export interface SiteAuditVerdict {
	group: string;
	label: "pass" | "warn" | "fail";
	/** The self-assessment question the page falls short on; null for a pass. */
	question: string | null;
	/** Up to three passages from the page, each under 25 words. */
	quotes: string[];
	reason: string;
}

export interface SiteAuditEvidence {
	text: string;
	/** Pages the result names, when it names any. */
	pages?: string[];
	/** The model and prompt behind an LLM-judged result, and what judging the page cost. */
	judge?: { model: string; promptVersion: string; pageCostUsd: number };
	verdicts?: SiteAuditVerdict[];
	/** The CrUX record a Core Web Vitals result read. */
	fieldData?: SiteAuditFieldData;
	/** What a local business check compared. */
	local?: SiteAuditLocalEvidence;
	/** The groups of copied pages a duplicate-content result found. */
	duplicates?: SiteAuditDuplicateGroup[];
	/** What's wrong with each page a site-wide crawl check names. */
	issues?: SiteAuditPageIssue[];
	/** The groups of pages a doorway-risk result read as one page with a place swapped. */
	doorways?: SiteAuditDoorwayCluster[];
}

export interface SiteAuditDoorwayCluster {
	/** Every page in the group. */
	pages: string[];
	/** The median share of each page's text found on the group's other pages, from 0 to 1; null when it wasn't read. */
	sharedShare: number | null;
	examplePair: [string, string] | null;
	/** Doorway: most pages read add nothing for their place. Partial: some don't. */
	outcome: "doorway" | "partial" | "area-specific" | "not-area-pages" | "not-alike" | "not_checked";
	reason: string;
	/** The pages read and judged, spread across the group. */
	sampled: {
		url: string;
		place: string | null;
		areaSpecific: boolean;
		reason: string;
		quote: string | null;
	}[];
	judge: { model: string; promptVersion: string; costUsd: number } | null;
}

export interface SiteAuditDuplicateGroup {
	/** Exact: the same main text. Near: most of it. */
	kind: "exact" | "near";
	/** The least main text any two linked pages in the group share, from 0 to 1. */
	similarity: number;
	pages: string[];
}

export interface SiteAuditPageIssue {
	page: string;
	issue: string;
}

export type SiteAuditLocalVerdict = "match" | "close" | "unit-differs" | "mismatch" | "missing";

export interface SiteAuditLocalComparison {
	part: "name" | "address" | "phone" | "website";
	against: "business-profile" | "record";
	verdict: SiteAuditLocalVerdict;
}

/**
 * Only the site's own values and the verdicts are kept. Google's Business Profile values may not be
 * stored, so a view that shows them reads them live from Places by `placeId`, with attribution.
 */
export interface SiteAuditLocalEvidence {
	placeId?: string;
	site?: { name: string | null; phones: string[]; address: string | null };
	comparisons?: SiteAuditLocalComparison[];
	/** Each of the subject's services and the audited or linked pages found for it. */
	services?: { service: string; pages: string[] }[];
	facts?: SiteAuditSiteFact[];
	/** Kinds of fact on record that no audited page states. */
	factsNotStated?: string[];
}

/** A fact the site states about the business, checked against the subject's record as AI answers are. */
export interface SiteAuditSiteFact {
	kind: string;
	page: string;
	passage: string;
	claimed: string;
	onRecord: string | null;
	verdict: "match" | "mismatch" | "unverified";
	/** AI answers that got the same fact wrong; `sameAsSite` when they say what the site says. */
	answers?: {
		runId: string;
		model: string;
		askedAt: string;
		claimed: string;
		sameAsSite: boolean;
		citesSite: boolean;
	}[];
}

export interface SiteAuditFieldData {
	scope: "origin" | "url";
	key: string;
	formFactor: "PHONE" | "ALL";
	lcpMs: number | null;
	inpMs: number | null;
	cls: number | null;
	firstDate: string;
	lastDate: string;
}

/** One check's result in an audit: for one page, or for the whole site when `page_id` is null. */
export const siteAuditResults = pgTable(
	"site_audit_results",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		auditId: uuid("audit_id").notNull(),
		pageId: uuid("page_id"),
		checkId: text("check_id").notNull(),
		status: siteAuditCheckStatus("status").notNull(),
		evidence: jsonb("evidence").$type<SiteAuditEvidence>().notNull(),
		fix: text("fix"),
	},
	(table) => [
		index("site_audit_results_subject_id_idx").on(table.subjectId),
		unique("site_audit_results_check_key").on(table.auditId, table.checkId, table.pageId).nullsNotDistinct(),
		foreignKey({
			name: "site_audit_results_audit_fk",
			columns: [table.auditId, table.subjectId],
			foreignColumns: [siteAudits.id, siteAudits.subjectId],
		}).onDelete("cascade"),
		// A page's result belongs to a page of the same audit.
		foreignKey({
			name: "site_audit_results_page_fk",
			columns: [table.pageId, table.auditId, table.subjectId],
			foreignColumns: [siteAuditPages.id, siteAuditPages.auditId, siteAuditPages.subjectId],
		}).onDelete("cascade"),
		check("site_audit_results_check_id_check", sql`btrim(${table.checkId}) <> ''`),
	],
).enableRLS();

export type SiteAuditResult = typeof siteAuditResults.$inferSelect;

export const crawlUrlState = pgEnum("site_audit_crawl_state", ["pending", "fetched", "skipped"]);
export type CrawlUrlState = (typeof crawlUrlState.enumValues)[number];

export const CRAWL_SKIP_REASONS = [
	"non-html",
	"robots",
	"translation",
	"boilerplate",
	"page-limit",
	"budget",
	"crawl-delay",
	"host-stopped",
] as const;
export type CrawlSkipReason = (typeof CRAWL_SKIP_REASONS)[number];

/**
 * A full audit's crawl frontier: every same-site URL it found, how, and what became of it. A crawl
 * resumes from the pending rows, so a page fetched before a worker restart isn't fetched again.
 */
export const siteAuditCrawlUrls = pgTable(
	"site_audit_crawl_urls",
	{
		id: uuid("id").defaultRandom().primaryKey().notNull(),
		subjectId: text("subject_id")
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		auditId: uuid("audit_id").notNull(),
		url: text("url").notNull(),
		foundVia: text("found_via").$type<"sample" | "sitemap" | "link">().notNull(),
		depth: smallint("depth").notNull(),
		/** Discovery order, which breaks ties within a depth. */
		seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity().notNull(),
		/** Legal, careers and translated pages are crawled only after everything else, as upstream's sampler picks them. */
		deferred: text("deferred").$type<"translation" | "boilerplate">(),
		state: crawlUrlState("state").default("pending").notNull(),
		skipReason: text("skip_reason").$type<CrawlSkipReason>(),
		pageId: uuid("page_id"),
		/** A sitemap lists the URL, however the crawl first found it. */
		inSitemap: boolean("in_sitemap").default(false).notNull(),
	},
	(table) => [
		index("site_audit_crawl_urls_subject_id_idx").on(table.subjectId),
		unique("site_audit_crawl_urls_audit_url_key").on(table.auditId, table.url),
		index("site_audit_crawl_urls_frontier_idx")
			.on(table.auditId, table.depth, table.seq)
			.where(sql`${table.state} = 'pending'`),
		foreignKey({
			name: "site_audit_crawl_urls_audit_fk",
			columns: [table.auditId, table.subjectId],
			foreignColumns: [siteAudits.id, siteAudits.subjectId],
		}).onDelete("cascade"),
		foreignKey({
			name: "site_audit_crawl_urls_page_fk",
			columns: [table.pageId, table.auditId, table.subjectId],
			foreignColumns: [siteAuditPages.id, siteAuditPages.auditId, siteAuditPages.subjectId],
		}).onDelete("cascade"),
		check("site_audit_crawl_urls_found_via_check", sql`${table.foundVia} IN ('sample', 'sitemap', 'link')`),
		check("site_audit_crawl_urls_depth_check", sql`${table.depth} >= 0`),
		check("site_audit_crawl_urls_deferred_check", sql`${table.deferred} IN ('translation', 'boilerplate')`),
		check(
			"site_audit_crawl_urls_skip_reason_check",
			sql`(${table.state} = 'skipped') = (${table.skipReason} IS NOT NULL) AND ${table.skipReason} IN ('non-html', 'robots', 'translation', 'boilerplate', 'page-limit', 'budget', 'crawl-delay', 'host-stopped')`,
		),
		check("site_audit_crawl_urls_page_check", sql`${table.state} = 'fetched' OR ${table.pageId} IS NULL`),
	],
).enableRLS();

export type SiteAuditCrawlUrl = typeof siteAuditCrawlUrls.$inferSelect;

/** How a subject's site is audited; a subject without a row uses the defaults. */
export const siteAuditSettings = pgTable(
	"site_audit_settings",
	{
		subjectId: text("subject_id")
			.primaryKey()
			.references(() => brands.id, { onDelete: "cascade" })
			.notNull(),
		/** Pages a full audit crawls at most. */
		pageLimit: smallint("page_limit").notNull(),
		/** Starts a full audit every month, within the run planner's budget. */
		monthlyFullAudit: boolean("monthly_full_audit").default(false).notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [check("site_audit_settings_page_limit_check", sql`${table.pageLimit} BETWEEN 50 AND 2000`)],
).enableRLS();
