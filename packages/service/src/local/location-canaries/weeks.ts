import { CANARY_INTERVAL_DAYS, DEGRADED_AFTER_WEEKS, DEGRADED_BELOW } from "./constants";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The Monday (UTC) of the week `at` falls in, as YYYY-MM-DD. */
export function weekStartOf(at: Date): string {
	const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
	const sinceMonday = (day.getUTCDay() + 6) % 7;
	return new Date(day.getTime() - sinceMonday * DAY_MS).toISOString().slice(0, 10);
}

export function addWeeks(weekStart: string, weeks: number): string {
	return new Date(Date.parse(`${weekStart}T00:00:00Z`) + weeks * CANARY_INTERVAL_DAYS * DAY_MS)
		.toISOString()
		.slice(0, 10);
}

export interface RouteWeek {
	model: string;
	provider: string;
	weekStart: string;
	checks: number;
	judged: number;
	passed: number;
}

export interface RouteIdentity {
	model: string;
	provider: string;
}

export const routeKey = (route: RouteIdentity) => `${route.model}|${route.provider}`;

export interface RouteHealth extends RouteIdentity {
	degraded: boolean;
	/** The first of the low weeks that made it degraded. */
	degradedSince: string | null;
}

export const passRate = (week: Pick<RouteWeek, "judged" | "passed">) =>
	week.judged === 0 ? null : week.passed / week.judged;

/** When the current run of low weeks degraded the route, or null while it's healthy. */
function degradedSince(routeWeeks: readonly RouteWeek[]): string | null {
	const judged = routeWeeks
		.filter((week) => passRate(week) !== null)
		.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
	let lowRun: string[] = [];
	for (const week of judged) {
		lowRun = (passRate(week) ?? 0) < DEGRADED_BELOW ? [...lowRun, week.weekStart] : [];
	}
	return lowRun.length >= DEGRADED_AFTER_WEEKS ? (lowRun[0] ?? null) : null;
}

/**
 * Each route's health from its finished weeks, oldest first: `DEGRADED_AFTER_WEEKS` low weeks in a
 * row degrade it, and a week at or above `DEGRADED_BELOW` restores it. A week with nothing judged
 * changes neither, and the week under way doesn't count until it ends.
 */
export function routeHealth(weeks: readonly RouteWeek[], now: Date): Map<string, RouteHealth> {
	const current = weekStartOf(now);
	const byRoute = new Map<string, RouteWeek[]>();
	for (const week of weeks.filter((w) => w.weekStart < current)) {
		byRoute.set(routeKey(week), [...(byRoute.get(routeKey(week)) ?? []), week]);
	}
	const health = new Map<string, RouteHealth>();
	for (const [key, routeWeeks] of byRoute) {
		const since = degradedSince(routeWeeks);
		const { model, provider } = routeWeeks[0] as RouteWeek;
		health.set(key, { model, provider, degraded: since !== null, degradedSince: since });
	}
	return health;
}
