import { db } from "@workspace/lib/db/db";
import { brands } from "@workspace/lib/db/schema";
import { desc, eq } from "drizzle-orm";
import { locationCanaries, subjectServiceAreas } from "../schema";
import { loadRouteWeeks } from "./health";
import { canarySpendThisMonth } from "./start";
import { addWeeks, type RouteHealth, type RouteWeek, routeHealth, routeKey, weekStartOf } from "./weeks";

/** Weeks the ops page shows, the one under way last. */
export const REPORT_WEEKS = 6;

export interface RouteRow extends RouteHealth {
	/** One per shown week, oldest first; null for a week with no canaries. */
	weeks: (RouteWeek | null)[];
}

export interface CanaryReport {
	weekStarts: string[];
	routes: RouteRow[];
	recent: Awaited<ReturnType<typeof recentCanaries>>;
	spentThisMonthUsd: number;
}

async function recentCanaries(limit: number) {
	return db
		.select({
			id: locationCanaries.id,
			subjectName: brands.name,
			areaName: subjectServiceAreas.name,
			weekStart: locationCanaries.weekStart,
			model: locationCanaries.model,
			provider: locationCanaries.provider,
			fidelityTier: locationCanaries.fidelityTier,
			location: locationCanaries.location,
			radiusMeters: locationCanaries.radiusMeters,
			status: locationCanaries.status,
			verdict: locationCanaries.verdict,
			cityMatch: locationCanaries.cityMatch,
			probeAnswer: locationCanaries.probeAnswer,
			businessesNamed: locationCanaries.businessesNamed,
			businessesPlaced: locationCanaries.businessesPlaced,
			medianMiles: locationCanaries.medianMiles,
			costUsd: locationCanaries.costUsd,
			lastError: locationCanaries.lastError,
			createdAt: locationCanaries.createdAt,
		})
		.from(locationCanaries)
		.innerJoin(brands, eq(brands.id, locationCanaries.subjectId))
		.leftJoin(subjectServiceAreas, eq(subjectServiceAreas.id, locationCanaries.areaId))
		.orderBy(desc(locationCanaries.createdAt))
		.limit(limit);
}

/** Every route's recent weeks and health, the latest canaries and this month's spend. Needs agency access. */
export async function canaryReport(now = new Date(), recent = 50): Promise<CanaryReport> {
	const current = weekStartOf(now);
	const weekStarts = Array.from({ length: REPORT_WEEKS }, (_, i) => addWeeks(current, i - REPORT_WEEKS + 1));
	const [weeks, latest, spentThisMonthUsd] = await Promise.all([
		loadRouteWeeks(addWeeks(current, -52)),
		recentCanaries(recent),
		canarySpendThisMonth(now),
	]);
	const health = routeHealth(weeks, now);
	const byRoute = new Map<string, RouteWeek[]>();
	for (const week of weeks) byRoute.set(routeKey(week), [...(byRoute.get(routeKey(week)) ?? []), week]);
	const routes = [...byRoute]
		.map(([key, routeWeeks]) => {
			const { model, provider } = routeWeeks[0];
			return {
				...(health.get(key) ?? { model, provider, degraded: false, degradedSince: null }),
				weeks: weekStarts.map((start) => routeWeeks.find((week) => week.weekStart === start) ?? null),
			};
		})
		.filter((route) => route.degraded || route.weeks.some((week) => week !== null))
		.sort((a, b) => a.model.localeCompare(b.model) || a.provider.localeCompare(b.provider));
	return { weekStarts, routes, recent: latest, spentThisMonthUsd };
}
