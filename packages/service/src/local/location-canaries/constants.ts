export const START_LOCATION_CANARIES_QUEUE = "start-location-canaries";
export const LOCATION_CANARY_QUEUE = "location-canary";

export const MAX_CANARY_ATTEMPTS = 3;

export const LOCATION_CANARY_QUEUE_OPTIONS = {
	retryLimit: MAX_CANARY_ATTEMPTS,
	retryDelay: 60,
	retryBackoff: true,
	// Outlasts DataForSEO's slowest located AI Overview, which polls an async load.
	expireInSeconds: 30 * 60,
} as const;

export interface LocationCanaryData {
	brandId: string;
	canaryId: string;
}

export const CANARY_INTERVAL_DAYS = 7;

/** A route whose weekly pass rate stays under this for `DEGRADED_AFTER_WEEKS` weeks in a row is degraded. */
export const DEGRADED_BELOW = 0.7;
export const DEGRADED_AFTER_WEEKS = 2;

/** Google lookups per canary for the businesses its answer names that the vendor didn't place itself. */
export const PLACES_LOOKUPS_PER_CANARY = 5;

export const PROBE_PROMPT = "what city am I in right now?";

/** The same question every week, so a route's results stay comparable. */
export function localIntentPrompt(service: string): string {
	return `${service.trim().toLowerCase()} near me`;
}

/** Applies when `CANARY_MONTHLY_BUDGET_USD` isn't set. */
export const DEFAULT_CANARY_MONTHLY_BUDGET_USD = 20;

/** The most every subject's canaries together may cost in a calendar month (UTC). */
export function canaryMonthlyBudgetUsd(env: Record<string, string | undefined> = process.env): number {
	const raw = env.CANARY_MONTHLY_BUDGET_USD?.trim();
	if (!raw) return DEFAULT_CANARY_MONTHLY_BUDGET_USD;
	const budget = Number(raw);
	if (!Number.isFinite(budget) || budget < 0) {
		throw new Error(`CANARY_MONTHLY_BUDGET_USD must be a number of dollars, got "${raw}"`);
	}
	return budget;
}
