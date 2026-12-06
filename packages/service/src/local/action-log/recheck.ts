import { db } from "@workspace/lib/db/db";
import { brands } from "@workspace/lib/db/schema";
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { QueuedScanRun } from "../grid-scans";
import { degradedRoutes } from "../location-canaries/health";
import { routeKey } from "../location-canaries/weeks";
import { MAX_INTERVAL_DAYS } from "../run-planner/constants";
import { type GridScan, gridScanRuns, gridScans, type SubjectAction, subjectActions } from "../schema";
import { stoppedVendors } from "../vendor-spend/stops";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Far enough back to find the last scan of a series on the longest schedule interval. */
const BASELINE_LOOKBACK_DAYS = MAX_INTERVAL_DAYS + 1;

const startOfDay = (day: string) => new Date(`${day}T00:00:00Z`);

/** The UTC day its prompts run again. */
export function recheckDueOn(action: Pick<SubjectAction, "doneOn" | "recheckAfterDays">): string {
	return new Date(startOfDay(action.doneOn).getTime() + action.recheckAfterDays * DAY_MS).toISOString().slice(0, 10);
}

type BaselineOf = Pick<SubjectAction, "subjectId" | "promptIds" | "areaId" | "doneOn">;

/**
 * The latest scheduled scan of each series of the action's prompts (one area's, for a gap) that
 * started before the day it was done. Its re-check runs these again on the same route and points.
 */
export async function baselineScans(action: BaselineOf): Promise<GridScan[]> {
	if (action.promptIds.length === 0) return [];
	const doneAt = startOfDay(action.doneOn);
	const filters = [
		eq(gridScans.subjectId, action.subjectId),
		isNull(gridScans.actionId),
		inArray(gridScans.promptId, action.promptIds),
		lt(gridScans.createdAt, doneAt),
		gte(gridScans.createdAt, new Date(doneAt.getTime() - BASELINE_LOOKBACK_DAYS * DAY_MS)),
	];
	if (action.areaId) filters.push(eq(gridScans.areaId, action.areaId));
	const series = [gridScans.areaId, gridScans.promptId, gridScans.model, gridScans.provider, gridScans.pointKind];
	return db
		.selectDistinctOn(series)
		.from(gridScans)
		.where(and(...filters))
		.orderBy(...series, desc(gridScans.createdAt));
}

const dueFilter = (now: Date) =>
	and(
		isNull(subjectActions.recheckStartedAt),
		sql`${subjectActions.doneOn} + ${subjectActions.recheckAfterDays} <= (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date`,
	);

/** The subjects with a re-check due, for every subject the scope reaches. */
export async function subjectsWithDueRechecks(now = new Date()): Promise<string[]> {
	const rows = await db
		.selectDistinct({ subjectId: subjectActions.subjectId })
		.from(subjectActions)
		.where(dueFilter(now));
	return rows.map(({ subjectId }) => subjectId);
}

export interface StartedRechecks {
	/** Actions whose re-check started, or that turned out to have nothing to re-run. */
	actionIds: string[];
	scanIds: string[];
	runs: QueuedScanRun[];
}

async function startRecheck(action: SubjectAction, baseline: readonly GridScan[], now: Date, started: StartedRechecks) {
	await db.transaction(async (tx) => {
		const claimed = await tx
			.update(subjectActions)
			.set({ recheckStartedAt: now })
			.where(and(eq(subjectActions.id, action.id), isNull(subjectActions.recheckStartedAt)))
			.returning({ id: subjectActions.id });
		if (claimed.length === 0) return;
		started.actionIds.push(action.id);
		for (const scan of baseline) {
			const points = await tx
				.selectDistinctOn([gridScanRuns.pointId], { pointId: gridScanRuns.pointId, location: gridScanRuns.location })
				.from(gridScanRuns)
				.where(eq(gridScanRuns.scanId, scan.id))
				.orderBy(gridScanRuns.pointId, asc(gridScanRuns.repeat));
			if (points.length === 0) continue;
			const [copy] = await tx
				.insert(gridScans)
				.values({
					subjectId: scan.subjectId,
					areaId: scan.areaId,
					promptId: scan.promptId,
					model: scan.model,
					provider: scan.provider,
					webSearchEnabled: scan.webSearchEnabled,
					version: scan.version,
					fidelityTier: scan.fidelityTier,
					pointKind: scan.pointKind,
					repeats: scan.repeats,
					uncovered: scan.uncovered,
					estimatedCostUsd: scan.estimatedCostUsd,
					pointsPlanned: points.length,
					actionId: action.id,
				})
				.returning({ id: gridScans.id });
			const runs = await tx
				.insert(gridScanRuns)
				.values(
					points.flatMap((point) =>
						Array.from({ length: scan.repeats }, (_, i) => ({
							subjectId: scan.subjectId,
							scanId: copy.id,
							pointId: point.pointId,
							location: point.location,
							repeat: i + 1,
						})),
					),
				)
				.returning({ id: gridScanRuns.id });
			started.scanIds.push(copy.id);
			started.runs.push(...runs.map((run) => ({ id: run.id, provider: scan.provider })));
		}
	});
}

/**
 * Starts the re-check of each of the subject's actions that's due: its baseline scans again, on
 * the same route, points and repeats. An action with no baseline scan is marked started with nothing
 * to run. One waiting on a stopped vendor waits for it to be resumed, and one on a route the canaries
 * have marked degraded waits for the route to recover. The caller queues the runs.
 */
export async function startDueRechecks(subjectId: string, now = new Date()): Promise<StartedRechecks> {
	const started: StartedRechecks = { actionIds: [], scanIds: [], runs: [] };
	const [brand] = await db.select({ enabled: brands.enabled }).from(brands).where(eq(brands.id, subjectId));
	if (!brand?.enabled) return started;
	const due = await db
		.select()
		.from(subjectActions)
		.where(and(eq(subjectActions.subjectId, subjectId), dueFilter(now)))
		.orderBy(asc(subjectActions.createdAt));
	if (due.length === 0) return started;
	const [stopped, degraded] = await Promise.all([stoppedVendors(), degradedRoutes(now)]);
	for (const action of due) {
		const baseline = await baselineScans(action);
		if (baseline.some((scan) => stopped.has(scan.provider) || degraded.has(routeKey(scan)))) continue;
		await startRecheck(action, baseline, now, started);
	}
	return started;
}
