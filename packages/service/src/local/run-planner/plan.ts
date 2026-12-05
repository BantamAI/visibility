import type { FidelityTier, ModelConfig, Provider } from "@workspace/lib/providers";
import { PROJECTION_DAYS_PER_MONTH } from "@workspace/lib/usage";
import { PLACES_SKU_COST_USD } from "../../providers/places/google";
import {
	CANARY_INTERVAL_DAYS,
	localIntentPrompt,
	PLACES_LOOKUPS_PER_CANARY,
	PROBE_PROMPT,
} from "../location-canaries/constants";
import { whyNotHonoured } from "../locations/route";
import { toRunLocation } from "../locations/run-location";
import type { SamplePoint, SamplePointKind } from "../schema";
import { distanceMeters } from "../service-areas/geo";
import { CITY_TAG_PREFIX, cityTag, NEAR_ME_TAG } from "./constants";
import { type PlannerRoute, routeFor } from "./routes";

export interface RunCadence {
	/** Days between full scans: every point of every route. */
	scanIntervalDays: number;
	/** Days between centroid runs on the two cheapest T1 routes, which run more often than full scans. */
	centroidIntervalDays: number;
	repeats: number;
}

export type PlannerPoint = Pick<
	SamplePoint,
	| "id"
	| "areaId"
	| "kind"
	| "label"
	| "lat"
	| "lng"
	| "city"
	| "region"
	| "country"
	| "postalCode"
	| "timezone"
	| "googleCanonicalName"
>;

export interface PlanArea {
	id: string;
	centerLat: number;
	centerLng: number;
	radiusMeters: number;
}

export interface PlanInput {
	/** The subject's picked targets. */
	targets: readonly ModelConfig[];
	prompts: readonly { id: string; tags: readonly string[] }[];
	/** Active points only. */
	points: readonly PlannerPoint[];
	cadence: RunCadence;
	getProvider: (id: string) => Provider;
	/** Routes the canaries have marked degraded. Their engine pauses rather than switching routes. */
	isDegraded?: (route: PlannerRoute) => boolean;
	/** The subject's areas, whose central cities the canaries ask from. */
	areas?: readonly PlanArea[];
	/** The service the canaries' local-intent prompt asks for. Without one there are no canaries. */
	canaryService?: string | null;
	/** The subject's monthly full site audit, which spends from the same budget. */
	siteAudit?: PlannedSiteAudit | null;
}

export interface PlannedSiteAudit {
	costPerMonthUsd: number;
}

export interface PlannedSeries {
	engine: string;
	config: ModelConfig;
	tier: FidelityTier;
	pointKind: SamplePointKind;
	pointIds: string[];
	promptIds: string[];
	/**
	 * Prompts that name a city, with the points they run on: that city's points, or the
	 * centroid standing in for one the route can't place (listed as uncovered).
	 */
	scopedPrompts?: Record<string, ScopedPromptPoints>;
	intervalDays: number;
	repeats: number;
	runsPerMonth: number;
	costPerRunUsd: number | null;
	costPerMonthUsd: number | null;
}

export interface ScopedPromptPoints {
	pointIds: string[];
	uncoveredPointIds: string[];
}

/**
 * A point the engine's route can't place. It takes the results of the nearest city
 * centroid in its area that the route can place, which is already in the plan, so it
 * adds no runs. With no such centroid, `standIn` is null and the point is a gap.
 */
export interface UncoveredPoint {
	engine: string;
	pointId: string;
	pointLabel: string;
	reason: string;
	standIn: { pointId: string; pointLabel: string } | null;
}

/** One route's weekly canary in one area, asked from the area's central city. */
export interface PlannedCanary {
	engine: string;
	config: ModelConfig;
	tier: FidelityTier;
	areaId: string;
	pointId: string;
	radiusMeters: number;
	localPrompt: string;
	probePrompt: string | null;
	runsPerCheck: number;
	/** Its runs plus the Google lookups that place the businesses its answer names. */
	costPerCheckUsd: number | null;
	runsPerMonth: number;
	costPerMonthUsd: number | null;
}

export interface PausedEngine {
	engine: string;
	config: ModelConfig;
	tier: FidelityTier;
}

export interface RunPlan {
	series: PlannedSeries[];
	uncovered: UncoveredPoint[];
	paused: PausedEngine[];
	canaries: PlannedCanary[];
	siteAudit: PlannedSiteAudit | null;
	/** Series and canaries. */
	runsPerMonth: number;
	/** Of the runs that have a cost estimate, plus the site audit. */
	costPerMonthUsd: number;
	unpricedRunsPerMonth: number;
}

const CHEAP_T1_ROUTES = 2;

interface RouteGroup {
	engine: string;
	route: PlannerRoute;
	kind: SamplePointKind;
	points: PlannerPoint[];
	refused: { point: PlannerPoint; standIn: PlannerPoint | null }[];
}

type PlanPrompt = PlanInput["prompts"][number];

const isNearMe = (prompt: PlanPrompt) => prompt.tags.includes(NEAR_ME_TAG);
const citiesOf = (prompt: PlanPrompt) => prompt.tags.filter((tag) => tag.startsWith(CITY_TAG_PREFIX));

function scopedPoints(group: RouteGroup, cities: readonly string[]): ScopedPromptPoints | null {
	const inCity = (point: PlannerPoint) => point.city !== null && cities.includes(cityTag(point.city, point.region));
	const pointIds = new Set(group.points.filter(inCity).map((point) => point.id));
	const uncoveredPointIds: string[] = [];
	for (const { point, standIn } of group.refused) {
		if (!inCity(point)) continue;
		uncoveredPointIds.push(point.id);
		if (standIn) pointIds.add(standIn.id);
	}
	return pointIds.size === 0 ? null : { pointIds: [...pointIds], uncoveredPointIds };
}

/** The prompts a group runs, and how many runs one scan of them all makes. */
function groupPrompts(group: RouteGroup, prompts: readonly PlanPrompt[]) {
	// A T5 run sends no location, so a "near me" prompt there would measure wherever the vendor's server is.
	const runsNearMe = group.route.tier !== "T5";
	const promptIds: string[] = [];
	const scopedPrompts: Record<string, ScopedPromptPoints> = {};
	let runsPerScan = 0;
	for (const prompt of prompts) {
		if (isNearMe(prompt) && !runsNearMe) continue;
		const cities = citiesOf(prompt);
		if (cities.length === 0) {
			if (group.kind !== "centroid" && !isNearMe(prompt)) continue;
			promptIds.push(prompt.id);
			runsPerScan += group.points.length;
			continue;
		}
		if (group.kind !== "centroid") continue;
		const scoped = scopedPoints(group, cities);
		if (!scoped) continue;
		promptIds.push(prompt.id);
		scopedPrompts[prompt.id] = scoped;
		runsPerScan += scoped.pointIds.length;
	}
	return { promptIds, scopedPrompts: Object.keys(scopedPrompts).length > 0 ? scopedPrompts : undefined, runsPerScan };
}

function nearestStandIn(point: PlannerPoint, served: readonly PlannerPoint[]): PlannerPoint | null {
	let best: { point: PlannerPoint; meters: number } | null = null;
	for (const candidate of served) {
		if (candidate.kind !== "centroid" || candidate.areaId !== point.areaId) continue;
		const meters = distanceMeters(point, candidate);
		if (!best || meters < best.meters) best = { point: candidate, meters };
	}
	return best?.point ?? null;
}

interface LocatedRoute {
	engine: string;
	route: PlannerRoute;
	centroids: PlannerPoint[];
}

function assignRoutes(input: PlanInput) {
	const groups: RouteGroup[] = [];
	const uncovered: UncoveredPoint[] = [];
	const paused: PausedEngine[] = [];
	const located: LocatedRoute[] = [];
	for (const engine of new Set(input.targets.map((target) => target.model))) {
		const route = routeFor(engine, input.targets);
		if (!route) continue;
		const provider = input.getProvider(route.config.provider);
		const served: PlannerPoint[] = [];
		const refused: { point: PlannerPoint; reason: string }[] = [];
		for (const point of input.points.filter((p) => route.pointKinds.includes(p.kind))) {
			const reason = whyNotHonoured(provider, route.config, { location: toRunLocation(point), tier: route.tier });
			if (reason) refused.push({ point, reason });
			else served.push(point);
		}
		if (route.tier !== "T5") {
			located.push({ engine, route, centroids: served.filter((point) => point.kind === "centroid") });
		}
		// A paused engine's canaries keep running, so they can see its route recover.
		if (input.isDegraded?.(route)) {
			paused.push({ engine, config: route.config, tier: route.tier });
			continue;
		}
		const standIns = refused.map(({ point, reason }) => ({ point, reason, standIn: nearestStandIn(point, served) }));
		for (const kind of new Set(served.map((point) => point.kind))) {
			groups.push({
				engine,
				route,
				kind,
				points: served.filter((point) => point.kind === kind),
				refused: standIns.filter(({ point }) => point.kind === kind),
			});
		}
		for (const { point, reason, standIn } of standIns) {
			uncovered.push({
				engine,
				pointId: point.id,
				pointLabel: point.label,
				reason,
				standIn: standIn && { pointId: standIn.id, pointLabel: standIn.label },
			});
		}
	}
	return { groups, uncovered, paused, located };
}

function cheapestT1Engines(groups: readonly RouteGroup[]): Set<string> {
	const cost = (group: RouteGroup) => group.route.costPerRunUsd ?? Number.POSITIVE_INFINITY;
	const engines = groups
		.filter((group) => group.kind === "centroid" && group.route.tier === "T1")
		.sort((a, b) => cost(a) - cost(b) || a.engine.localeCompare(b.engine))
		.map((group) => group.engine);
	return new Set([...new Set(engines)].slice(0, CHEAP_T1_ROUTES));
}

const CANARY_PLACES_COST_USD = PLACES_LOOKUPS_PER_CANARY * PLACES_SKU_COST_USD.text_search_enterprise;
const CANARIES_PER_MONTH = PROJECTION_DAYS_PER_MONTH / CANARY_INTERVAL_DAYS;

/** The city centroid nearest the area's center among those the route can place. */
function centralCity(area: PlanArea, centroids: readonly PlannerPoint[]): PlannerPoint | undefined {
	const center = { lat: area.centerLat, lng: area.centerLng };
	return centroids
		.filter((point) => point.areaId === area.id)
		.sort((a, b) => distanceMeters(center, a) - distanceMeters(center, b))[0];
}

/** A route's canaries, one per area it can place a city in. */
function routeCanaries({ engine, route, centroids }: LocatedRoute, areas: readonly PlanArea[], service: string) {
	const runsPerCheck = route.cityProbe ? 2 : 1;
	const costPerCheckUsd =
		route.costPerRunUsd === null ? null : route.costPerRunUsd * runsPerCheck + CANARY_PLACES_COST_USD;
	return areas.flatMap((area): PlannedCanary[] => {
		const point = centralCity(area, centroids);
		if (!point) return [];
		return [
			{
				engine,
				config: route.config,
				tier: route.tier,
				areaId: area.id,
				pointId: point.id,
				radiusMeters: area.radiusMeters,
				localPrompt: localIntentPrompt(service),
				probePrompt: route.cityProbe ? PROBE_PROMPT : null,
				runsPerCheck,
				costPerCheckUsd,
				runsPerMonth: runsPerCheck * CANARIES_PER_MONTH,
				costPerMonthUsd: costPerCheckUsd === null ? null : costPerCheckUsd * CANARIES_PER_MONTH,
			},
		];
	});
}

/**
 * A weekly canary for each route below T5 in each area. Engines that run nothing (no prompts for
 * them) get none, but a paused engine keeps its canaries.
 */
function planCanaries(input: PlanInput, located: readonly LocatedRoute[], running: ReadonlySet<string>) {
	const service = input.canaryService?.trim();
	if (!service) return [];
	return located
		.filter(({ engine }) => running.has(engine))
		.flatMap((route) => routeCanaries(route, input.areas ?? [], service));
}

/**
 * Expands a subject's prompts × engines × points × repeats into the series a schedule
 * runs. Each engine runs on one route, so its results stay comparable over time.
 */
export function planRuns(input: PlanInput): RunPlan {
	const { groups, uncovered, paused, located } = assignRoutes(input);
	const cheapT1Engines = cheapestT1Engines(groups);
	const { cadence } = input;

	const series: PlannedSeries[] = [];
	for (const group of groups) {
		const { engine, route, kind } = group;
		const { promptIds, scopedPrompts, runsPerScan } = groupPrompts(group, input.prompts);
		if (promptIds.length === 0) continue;
		const runsOften = kind === "centroid" && route.tier === "T1" && cheapT1Engines.has(engine);
		const intervalDays = runsOften ? cadence.centroidIntervalDays : cadence.scanIntervalDays;
		const runsPerMonth = runsPerScan * cadence.repeats * (PROJECTION_DAYS_PER_MONTH / intervalDays);
		series.push({
			engine,
			config: route.config,
			tier: route.tier,
			pointKind: kind,
			pointIds: group.points.map((point) => point.id),
			promptIds,
			...(scopedPrompts && { scopedPrompts }),
			intervalDays,
			repeats: cadence.repeats,
			runsPerMonth,
			costPerRunUsd: route.costPerRunUsd,
			costPerMonthUsd: route.costPerRunUsd === null ? null : route.costPerRunUsd * runsPerMonth,
		});
	}

	const running = new Set([...series.map((s) => s.engine), ...paused.map((p) => p.engine)]);
	const canaries = planCanaries(input, located, running);
	const lines = [...series, ...canaries];
	const siteAudit = input.siteAudit ?? null;
	return {
		series,
		uncovered,
		paused,
		canaries,
		siteAudit,
		runsPerMonth: lines.reduce((sum, line) => sum + line.runsPerMonth, 0),
		costPerMonthUsd:
			lines.reduce((sum, line) => sum + (line.costPerMonthUsd ?? 0), 0) + (siteAudit?.costPerMonthUsd ?? 0),
		unpricedRunsPerMonth: lines.reduce((sum, line) => sum + (line.costPerMonthUsd === null ? line.runsPerMonth : 0), 0),
	};
}

/** Why the plan can't be enabled under this budget, or null when it fits. */
export function budgetRefusal(plan: RunPlan, monthlyBudgetUsd: number | null): string | null {
	if (monthlyBudgetUsd === null) return "Set a monthly budget in the run plan first.";
	if (plan.unpricedRunsPerMonth > 0) {
		const unpriced = [...plan.series, ...plan.canaries].filter((line) => line.costPerMonthUsd === null);
		const providers = [...new Set(unpriced.map((line) => line.config.provider))];
		return `There's no cost estimate for ${providers.join(", ")}, so the plan can't be checked against the budget.`;
	}
	if (plan.costPerMonthUsd > monthlyBudgetUsd) {
		return `The plan costs about $${plan.costPerMonthUsd.toFixed(2)} a month, over the $${monthlyBudgetUsd.toFixed(2)} budget.`;
	}
	return null;
}
