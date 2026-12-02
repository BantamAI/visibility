import { db } from "@workspace/lib/db/db";
import { brands } from "@workspace/lib/db/schema";
import type { ModelConfig } from "@workspace/lib/providers";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { toRunLocation } from "../locations/run-location";
import { getRunSchedule, previewRunPlan } from "../run-planner/schedule";
import { locationCanaries } from "../schema";
import { stoppedVendors } from "../vendor-spend/stops";
import { routeKey, weekStartOf } from "./weeks";

export interface StartedCanary {
	id: string;
	provider: string;
}

export interface StartedCanaries {
	/** Why the subject's plan no longer fits its budget; nothing was started. */
	refusal: string | null;
	canaries: StartedCanary[];
	estimatedCostUsd: number;
	/** Due canaries the agency's canary budget had no room for this month. */
	heldForBudget: number;
}

const NOTHING: StartedCanaries = { refusal: null, canaries: [], estimatedCostUsd: 0, heldForBudget: 0 };

/**
 * Starts this week's canary for each of the subject's located routes in each area, where it hasn't
 * run yet, while the subject's plan fits its budget and the agency's canary budget has room
 * (`allowanceUsd`). A degraded route's canaries still run, so it can recover; a stopped vendor's wait
 * until it's resumed. The caller queues the returned canaries.
 */
export async function startDueCanaries(
	subjectId: string,
	scrapeTargets: readonly ModelConfig[],
	allowanceUsd: number,
	now = new Date(),
): Promise<StartedCanaries> {
	const schedule = await getRunSchedule(subjectId);
	if (!schedule.enabled) return NOTHING;
	const [brand] = await db.select({ enabled: brands.enabled }).from(brands).where(eq(brands.id, subjectId));
	if (!brand?.enabled) return NOTHING;

	const { plan, refusal, points } = await previewRunPlan(subjectId, schedule, scrapeTargets, [], now);
	if (refusal) return { ...NOTHING, refusal };
	if (plan.canaries.length === 0) return NOTHING;

	const weekStart = weekStartOf(now);
	const done = await db
		.select({ areaId: locationCanaries.areaId, model: locationCanaries.model, provider: locationCanaries.provider })
		.from(locationCanaries)
		.where(and(eq(locationCanaries.subjectId, subjectId), eq(locationCanaries.weekStart, weekStart)));
	const ran = new Set(done.map((row) => `${row.areaId}|${routeKey(row)}`));
	const stopped = await stoppedVendors();
	const pointById = new Map(points.map((point) => [point.id, point]));

	const started: StartedCanaries = { ...NOTHING, canaries: [] };
	for (const canary of plan.canaries) {
		const { config } = canary;
		const point = pointById.get(canary.pointId);
		if (!point || ran.has(`${canary.areaId}|${routeKey(config)}`) || stopped.has(config.provider)) continue;
		const cost = canary.costPerCheckUsd ?? 0;
		if (started.estimatedCostUsd + cost > allowanceUsd) {
			started.heldForBudget++;
			continue;
		}
		const [row] = await db
			.insert(locationCanaries)
			.values({
				subjectId,
				areaId: canary.areaId,
				weekStart,
				model: config.model,
				provider: config.provider,
				webSearchEnabled: config.webSearch,
				version: config.version ?? null,
				fidelityTier: canary.tier,
				pointId: point.id,
				location: toRunLocation(point),
				radiusMeters: canary.radiusMeters,
				localPrompt: canary.localPrompt,
				probePrompt: canary.probePrompt,
				estimatedCostUsd: canary.costPerCheckUsd,
			})
			.onConflictDoNothing()
			.returning({ id: locationCanaries.id });
		if (!row) continue;
		started.canaries.push({ id: row.id, provider: config.provider });
		started.estimatedCostUsd += cost;
	}
	return started;
}

export function startOfUtcMonth(now: Date): Date {
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Every subject's canary spend this calendar month (UTC), counting a canary still running at its
 * estimate until it costs more. Needs agency access.
 */
export async function canarySpendThisMonth(now = new Date()): Promise<number> {
	const [row] = await db
		.select({
			usd: sql<number>`coalesce(sum(CASE WHEN ${locationCanaries.status} = 'pending'
				THEN greatest(${locationCanaries.costUsd}, coalesce(${locationCanaries.estimatedCostUsd}, 0))
				ELSE ${locationCanaries.costUsd} END), 0)`.mapWith(Number),
		})
		.from(locationCanaries)
		.where(gte(locationCanaries.createdAt, startOfUtcMonth(now)));
	return row?.usd ?? 0;
}

/** Long past the last retry, so a canary still pending lost its job. */
export const STALE_CANARY_HOURS = 6;

/** Fails canaries whose jobs were lost, for every subject the scope reaches. */
export async function failStaleCanaries(now = new Date()): Promise<number> {
	const cutoff = new Date(now.getTime() - STALE_CANARY_HOURS * 60 * 60 * 1000);
	const stale = await db
		.select({ id: locationCanaries.id })
		.from(locationCanaries)
		.where(and(eq(locationCanaries.status, "pending"), lt(locationCanaries.createdAt, cutoff)));
	if (stale.length === 0) return 0;
	const failed = await db
		.update(locationCanaries)
		.set({ status: "failed", lastError: "The canary's job was lost before it settled.", completedAt: now })
		.where(
			and(
				inArray(
					locationCanaries.id,
					stale.map((canary) => canary.id),
				),
				eq(locationCanaries.status, "pending"),
			),
		)
		.returning({ id: locationCanaries.id });
	return failed.length;
}
