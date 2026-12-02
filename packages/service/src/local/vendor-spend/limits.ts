import type { ScanSpec } from "../grid-scans/plan-scans";
import type { PlannedCanary } from "../run-planner/plan";

/** A vendor whose day's spend runs past this multiple of its plan is stopped. */
export const OVERSPEND_FACTOR = 2;

export interface VendorSpend {
	provider: string;
	spendUsd: number;
	planUsd: number;
}

type PlannedCanaryRuns = Pick<PlannedCanary, "config" | "runsPerCheck"> & { costPerRunUsd: number | null };

/**
 * The most each vendor's scans and canaries can cost in a day: no interval is shorter than a
 * day, so at worst every scan and canary starts once. Only a canary's runs go to its vendor.
 */
export function dailyPlanByVendor(
	specs: readonly Pick<ScanSpec, "config" | "estimatedCostUsd">[],
	canaries: readonly PlannedCanaryRuns[] = [],
): Map<string, number> {
	const plan = new Map<string, number>();
	const add = (provider: string, usd: number) => plan.set(provider, (plan.get(provider) ?? 0) + usd);
	for (const spec of specs) add(spec.config.provider, spec.estimatedCostUsd ?? 0);
	for (const canary of canaries) add(canary.config.provider, (canary.costPerRunUsd ?? 0) * canary.runsPerCheck);
	return plan;
}

const microdollars = (usd: number) => Math.round(usd * 1_000_000);

/** A vendor with spend but no plan is over it: nothing enabled should have spent there. */
export function overspentVendors(spend: ReadonlyMap<string, number>, plan: ReadonlyMap<string, number>): VendorSpend[] {
	return [...spend].flatMap(([provider, spendUsd]) => {
		const planUsd = plan.get(provider) ?? 0;
		const over = microdollars(spendUsd) > microdollars(planUsd * OVERSPEND_FACTOR);
		return spendUsd > 0 && over ? [{ provider, spendUsd, planUsd }] : [];
	});
}
