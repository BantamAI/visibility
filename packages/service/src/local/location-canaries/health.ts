import { db } from "@workspace/lib/db/db";
import { gte, sql } from "drizzle-orm";
import { canaryRouteWeeks, locationCanaries } from "../schema";
import { addWeeks, type RouteHealth, type RouteWeek, routeHealth, weekStartOf } from "./weeks";

/** Far enough back that a route degraded for a while still shows as degraded. */
export const HEALTH_LOOKBACK_WEEKS = 12;

/** Every route's weekly canary counts from `fromWeek` on. Readable in any scope. */
export async function loadRouteWeeks(fromWeek: string): Promise<RouteWeek[]> {
	return db
		.select({
			model: canaryRouteWeeks.model,
			provider: canaryRouteWeeks.provider,
			weekStart: canaryRouteWeeks.weekStart,
			checks: canaryRouteWeeks.checks,
			judged: canaryRouteWeeks.judged,
			passed: canaryRouteWeeks.passed,
		})
		.from(canaryRouteWeeks)
		.where(gte(canaryRouteWeeks.weekStart, fromWeek))
		.orderBy(canaryRouteWeeks.weekStart);
}

/** Every route the canaries have marked degraded, keyed by `routeKey`. Readable in any scope. */
export async function degradedRoutes(now = new Date()): Promise<Map<string, RouteHealth>> {
	const weeks = await loadRouteWeeks(addWeeks(weekStartOf(now), -HEALTH_LOOKBACK_WEEKS));
	return new Map([...routeHealth(weeks, now)].filter(([, health]) => health.degraded));
}

/**
 * Recounts each route's recent weeks from every subject's canaries. Needs agency access. A week's
 * counts stay put once nothing in it changes.
 */
export async function rollUpCanaryWeeks(now = new Date()): Promise<void> {
	const from = addWeeks(weekStartOf(now), -HEALTH_LOOKBACK_WEEKS);
	await db
		.insert(canaryRouteWeeks)
		.select(
			db
				.select({
					model: locationCanaries.model,
					provider: locationCanaries.provider,
					weekStart: locationCanaries.weekStart,
					checks: sql<number>`count(*)::int`.as("checks"),
					judged: sql<number>`(count(*) FILTER (WHERE ${locationCanaries.verdict} IN ('pass', 'fail')))::int`.as(
						"judged",
					),
					passed: sql<number>`(count(*) FILTER (WHERE ${locationCanaries.verdict} = 'pass'))::int`.as("passed"),
					updatedAt: sql<Date>`now()`.as("updated_at"),
				})
				.from(locationCanaries)
				.where(gte(locationCanaries.weekStart, from))
				.groupBy(locationCanaries.model, locationCanaries.provider, locationCanaries.weekStart),
		)
		.onConflictDoUpdate({
			target: [canaryRouteWeeks.model, canaryRouteWeeks.provider, canaryRouteWeeks.weekStart],
			set: {
				checks: sql`excluded.checks`,
				judged: sql`excluded.judged`,
				passed: sql`excluded.passed`,
				updatedAt: sql`excluded.updated_at`,
			},
			setWhere: sql`(${canaryRouteWeeks.checks}, ${canaryRouteWeeks.judged}, ${canaryRouteWeeks.passed}) IS DISTINCT FROM (excluded.checks, excluded.judged, excluded.passed)`,
		});
}
