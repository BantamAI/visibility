import { db } from "@workspace/lib/db/db";
import { brands, prompts } from "@workspace/lib/db/schema";
import { getProvider, type ModelConfig, selectTargetsForBrand } from "@workspace/lib/providers";
import { and, asc, eq } from "drizzle-orm";
import { degradedRoutes } from "../location-canaries/health";
import { routeKey } from "../location-canaries/weeks";
import { type RunSchedule, samplePoints, subjectRunSchedules, subjectServiceAreas, subjectServices } from "../schema";
import { MAX_INTERVAL_DAYS, MAX_REPEATS } from "./constants";
import { budgetRefusal, type PlannerPoint, planRuns, type RunCadence, type RunPlan } from "./plan";

export type RunScheduleSettings = RunCadence & {
	enabled: boolean;
	monthlyBudgetUsd: number | null;
};

export const DEFAULT_RUN_SCHEDULE: RunScheduleSettings = {
	enabled: false,
	monthlyBudgetUsd: null,
	scanIntervalDays: 7,
	centroidIntervalDays: 7,
	repeats: 1,
};

export class RunScheduleError extends Error {
	override name = "RunScheduleError";
}

function ensure(condition: boolean, message: string): asserts condition {
	if (!condition) throw new RunScheduleError(message);
}

function isWhole(value: number, min: number, max: number): boolean {
	return Number.isInteger(value) && value >= min && value <= max;
}

export function validateRunScheduleSettings(settings: RunScheduleSettings): RunScheduleSettings {
	ensure(
		isWhole(settings.scanIntervalDays, 1, MAX_INTERVAL_DAYS),
		`Days between scans must be from 1 to ${MAX_INTERVAL_DAYS}`,
	);
	ensure(
		isWhole(settings.centroidIntervalDays, 1, MAX_INTERVAL_DAYS),
		`Days between city runs must be from 1 to ${MAX_INTERVAL_DAYS}`,
	);
	ensure(isWhole(settings.repeats, 1, MAX_REPEATS), `Repeats must be from 1 to ${MAX_REPEATS}`);
	const budget = settings.monthlyBudgetUsd;
	ensure(budget === null || (Number.isFinite(budget) && budget >= 0), "The budget can't be negative");
	return { ...settings, monthlyBudgetUsd: budget === null ? null : Math.round(budget * 100) / 100 };
}

function settingsFrom(row: RunSchedule | undefined): RunScheduleSettings {
	if (!row) return DEFAULT_RUN_SCHEDULE;
	return {
		enabled: row.enabled,
		monthlyBudgetUsd: row.monthlyBudgetUsd,
		scanIntervalDays: row.scanIntervalDays,
		centroidIntervalDays: row.centroidIntervalDays,
		repeats: row.repeats,
	};
}

export async function getRunSchedule(subjectId: string): Promise<RunScheduleSettings> {
	const [row] = await db.select().from(subjectRunSchedules).where(eq(subjectRunSchedules.subjectId, subjectId));
	return settingsFrom(row);
}

/**
 * The plan these settings would run for the subject, with why it can't be enabled, if it
 * can't. `adding` prices prompts before they're saved. Routes the canaries mark degraded
 * are paused.
 */
export async function previewRunPlan(
	subjectId: string,
	settings: RunScheduleSettings,
	scrapeTargets: readonly ModelConfig[],
	adding: readonly { id: string; tags: readonly string[] }[] = [],
	now = new Date(),
): Promise<{ plan: RunPlan; refusal: string | null; points: PlannerPoint[] }> {
	const [brand] = await db.select({ enabledModels: brands.enabledModels }).from(brands).where(eq(brands.id, subjectId));
	if (!brand) throw new RunScheduleError("No such subject");
	const [subjectPrompts, points, areas, [service], degraded] = await Promise.all([
		db
			.select({ id: prompts.id, tags: prompts.tags })
			.from(prompts)
			.where(and(eq(prompts.brandId, subjectId), eq(prompts.enabled, true))),
		db
			.select()
			.from(samplePoints)
			.where(and(eq(samplePoints.subjectId, subjectId), eq(samplePoints.active, true)))
			.orderBy(samplePoints.areaId, samplePoints.kind, samplePoints.label),
		db
			.select({
				id: subjectServiceAreas.id,
				centerLat: subjectServiceAreas.centerLat,
				centerLng: subjectServiceAreas.centerLng,
				radiusMeters: subjectServiceAreas.radiusMeters,
			})
			.from(subjectServiceAreas)
			.where(eq(subjectServiceAreas.subjectId, subjectId))
			.orderBy(asc(subjectServiceAreas.createdAt)),
		db
			.select({ name: subjectServices.name })
			.from(subjectServices)
			.where(eq(subjectServices.subjectId, subjectId))
			.orderBy(asc(subjectServices.createdAt), asc(subjectServices.name))
			.limit(1),
		degradedRoutes(now),
	]);
	const plan = planRuns({
		targets: selectTargetsForBrand([...scrapeTargets], brand.enabledModels),
		prompts: [...subjectPrompts, ...adding],
		points,
		cadence: settings,
		getProvider,
		isDegraded: (route) => degraded.has(routeKey(route.config)),
		areas,
		canaryService: service?.name ?? null,
	});
	return { plan, refusal: budgetRefusal(plan, settings.monthlyBudgetUsd), points };
}

/** Refuses to leave the schedule enabled when its plan doesn't fit the budget. */
export async function saveRunSchedule(
	subjectId: string,
	input: RunScheduleSettings,
	scrapeTargets: readonly ModelConfig[],
): Promise<RunScheduleSettings> {
	const settings = validateRunScheduleSettings(input);
	if (settings.enabled) {
		const { refusal } = await previewRunPlan(subjectId, settings, scrapeTargets);
		if (refusal) throw new RunScheduleError(refusal);
	}
	const [row] = await db
		.insert(subjectRunSchedules)
		.values({ subjectId, ...settings })
		.onConflictDoUpdate({ target: subjectRunSchedules.subjectId, set: settings })
		.returning();
	return settingsFrom(row);
}
